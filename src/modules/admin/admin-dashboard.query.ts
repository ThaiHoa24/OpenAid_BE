import type { PrismaService } from '../../database/prisma.service.js';

export interface AdminDashboardSummary {
  stats: {
    totalUsers: number;
    activeUsers: number;
    totalOrganizations: number;
    approvedOrganizations: number;
    pendingOrganizations: number;
    totalEvents: number;
    publishedEvents: number;
    totalLogs: number;
  };
  pendingOrganizations: {
    id: string;
    name: string;
    email: string;
    phoneNumber: string | null;
    status: 'PENDING';
  }[];
  recentLogs: {
    id: string;
    action: string;
    details: unknown;
    timestamp: string;
    actorName: string;
    actorRole: string;
  }[];
}

export async function readAdminDashboard(prisma: PrismaService) {
  const [summary] = await prisma.$queryRaw<AdminDashboardSummary[]>`
    WITH user_totals AS (
      SELECT count(*) AS total, count(*) FILTER (WHERE "isActive") AS active
      FROM users
    ),
    organization_totals AS (
      SELECT count(*) AS total,
             count(*) FILTER (WHERE status = 'APPROVED') AS approved,
             count(*) FILTER (WHERE status = 'PENDING') AS pending
      FROM organizations
    ),
    event_totals AS (
      SELECT count(*) AS total, count(*) FILTER (WHERE status = 'PUBLISHED') AS published
      FROM events
    ),
    pending AS (
      SELECT id, name, email, "phoneNumber", status, "createdAt"
      FROM organizations
      WHERE status = 'PENDING'
      ORDER BY "createdAt" DESC, id DESC
      LIMIT 4
    ),
    recent AS (
      SELECT id, action, details, "createdAt", "actorId"
      FROM transparency_logs
      ORDER BY "createdAt" DESC, id DESC
      LIMIT 5
    )
    SELECT jsonb_build_object(
             'totalUsers', u.total,
             'activeUsers', u.active,
             'totalOrganizations', o.total,
             'approvedOrganizations', o.approved,
             'pendingOrganizations', o.pending,
             'totalEvents', e.total,
             'publishedEvents', e.published,
             'totalLogs', (SELECT count(*) FROM transparency_logs)
           ) AS stats,
           COALESCE((
             SELECT jsonb_agg(to_jsonb(p) - 'createdAt' ORDER BY p."createdAt" DESC, p.id DESC)
             FROM pending p
           ), '[]'::jsonb) AS "pendingOrganizations",
           COALESCE((
             SELECT jsonb_agg(jsonb_build_object(
               'id', r.id,
               'action', r.action,
               'details', r.details,
               'timestamp', r."createdAt",
               'actorName', a."fullName",
               'actorRole', a."systemRole"
             ) ORDER BY r."createdAt" DESC, r.id DESC)
             FROM recent r
             JOIN users a ON a.id = r."actorId"
           ), '[]'::jsonb) AS "recentLogs"
    FROM user_totals u CROSS JOIN organization_totals o CROSS JOIN event_totals e
  `;
  return summary;
}
