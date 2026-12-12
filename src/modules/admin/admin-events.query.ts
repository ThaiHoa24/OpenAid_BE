import { Prisma, type EventStatus } from '@prisma/client';
import type { PrismaService } from '../../database/prisma.service.js';
import type { AdminEventQueryDto } from './dto/index.js';

export interface AdminEventCard {
  id: string;
  title: string;
  status: EventStatus;
  category: string | null;
  location: string;
  startDate: string;
  endDate: string | null;
  rejectionReason: string | null;
  organization: { name: string };
  createdBy: { fullName: string };
  totalRequiredVolunteers: number;
  totalApprovedVolunteers: number;
  donationsCount: number;
}

interface AdminEventResult {
  items: AdminEventCard[];
  counts: Record<string, number>;
}

export async function readAdminEventPage(
  prisma: PrismaService,
  query: AdminEventQueryDto,
  status?: EventStatus,
) {
  const term = query.search?.trim();
  // Treat wildcard characters in an admin's search as literal text.
  const pattern = term && `%${term.replace(/[\\%_]/g, '\\$&')}%`;
  const search = pattern
    ? Prisma.sql`AND (e.title ILIKE ${pattern} OR e.description ILIKE ${pattern}
                    OR e.location ILIKE ${pattern} OR o.name ILIKE ${pattern})`
    : Prisma.empty;
  const organization = query.organizationId
    ? Prisma.sql`AND e."organizationId" = ${query.organizationId}::uuid`
    : Prisma.empty;
  const filter = status ? Prisma.sql`WHERE status = ${status}::"EventStatus"` : Prisma.empty;

  const [page] = await prisma.$queryRaw<AdminEventResult[]>`
    WITH matched AS (
      SELECT e.id, e.status, e."createdAt"
      FROM events e
      JOIN organizations o ON o.id = e."organizationId"
      WHERE TRUE ${organization} ${search}
    ),
    page AS (
      SELECT id, "createdAt" FROM matched ${filter}
      ORDER BY "createdAt" DESC, id DESC
      LIMIT ${query.take} OFFSET ${query.skip}
    ),
    volunteer_totals AS (
      SELECT r."eventId", sum(r.quantity) AS total
      FROM volunteer_roles r JOIN page p ON p.id = r."eventId"
      GROUP BY r."eventId"
    ),
    approved_totals AS (
      SELECT a."eventId", count(*) AS total
      FROM volunteer_applications a JOIN page p ON p.id = a."eventId"
      WHERE a.status = 'APPROVED'
      GROUP BY a."eventId"
    ),
    donation_totals AS (
      SELECT d."eventId", count(*) AS total
      FROM donations d JOIN page p ON p.id = d."eventId"
      GROUP BY d."eventId"
    )
    SELECT COALESCE((
             SELECT jsonb_agg(jsonb_build_object(
               'id', e.id,
               'title', e.title,
               'status', e.status,
               'category', e.category,
               'location', e.location,
               'startDate', e."startDate",
               'endDate', e."endDate",
               'rejectionReason', e."rejectionReason",
               'organization', jsonb_build_object('name', o.name),
               'createdBy', jsonb_build_object('fullName', u."fullName"),
               'totalRequiredVolunteers', COALESCE(v.total, 0),
               'totalApprovedVolunteers', COALESCE(a.total, 0),
               'donationsCount', COALESCE(d.total, 0)
             ) ORDER BY p."createdAt" DESC, p.id DESC)
             FROM page p
             JOIN events e ON e.id = p.id
             JOIN organizations o ON o.id = e."organizationId"
             JOIN users u ON u.id = e."createdById"
             LEFT JOIN volunteer_totals v ON v."eventId" = e.id
             LEFT JOIN approved_totals a ON a."eventId" = e.id
             LEFT JOIN donation_totals d ON d."eventId" = e.id
           ), '[]'::jsonb) AS items,
           COALESCE((
             SELECT jsonb_object_agg(status, total)
             FROM (SELECT status, count(*) AS total FROM matched GROUP BY status) counts
           ), '{}'::jsonb) AS counts
  `;
  return page;
}
