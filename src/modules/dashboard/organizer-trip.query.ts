import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { Prisma, SystemRole } from '@prisma/client';
import type { AuthenticatedUser } from '../../common/types/authenticated-user.js';
import type { PrismaService } from '../../database/prisma.service.js';
import type { OrganizerTripDetails } from './organizer.service.js';

// PostgreSQL returns the nested timestamps and exact numeric values as text.
// Restore the same Date and Decimal values used by the paginated Prisma query.
function reviveTripValue(key: string, value: unknown) {
  if (typeof value !== 'string') return value;
  switch (key) {
    case 'departureDate':
    case 'completedAt':
    case 'createdAt':
    case 'updatedAt':
    case 'assignedAt':
    case 'unassignedAt':
    case 'reviewedAt':
    case 'arrivedAt':
    case 'distributedAt':
    case 'confirmedAt':
      return new Date(value);
    case 'quantity':
    case 'returnedQuantity':
    case 'lostQuantity':
    case 'distributedQuantity':
      return new Prisma.Decimal(value);
    default:
      return value;
  }
}

export async function readOrganizerTrip(
  prisma: PrismaService,
  actor: AuthenticatedUser,
  organizationId: string,
  tripId: string,
): Promise<OrganizerTripDetails> {
  // Keep the membership check and the trip's organization scope in one statement.
  // No access returns no row (403). An accessible scope with no matching trip
  // returns one null value (404), without revealing trips in other organizations.
  const [row] = await prisma.$queryRaw<{ trip: string | null }[]>`
    WITH permitted AS (
      SELECT ${organizationId}::uuid AS org
      WHERE ${actor.systemRole === SystemRole.ADMIN}::boolean OR EXISTS (
        SELECT 1 FROM organization_members m
        WHERE m."organizationId" = ${organizationId}::uuid
          AND m."userId" = ${actor.id}::uuid AND m.role = 'ORGANIZER'
      )
    ),
    target AS (
      SELECT t.*, jsonb_build_object(
        'id', e.id, 'title', e.title, 'status', e.status, 'organizationId', e."organizationId"
      ) AS event
      FROM permitted
      JOIN events e ON e."organizationId" = permitted.org
      JOIN trips t ON t."eventId" = e.id
      WHERE t.id = ${tripId}::uuid
    ),
    loads AS (
      SELECT tb.id, tb."assignedAt", to_jsonb(tb) || jsonb_build_object(
        'batch', to_jsonb(b) || jsonb_build_object(
          'quantity', b.quantity::text, 'returnedQuantity', b."returnedQuantity"::text,
          'lostQuantity', b."lostQuantity"::text,
          'itemType', jsonb_build_object('name', i.name),
          'unit', jsonb_build_object('name', u.name)
        )
      ) AS item
      FROM target t
      JOIN trip_batches tb ON tb."tripId" = t.id
      JOIN batches b ON b.id = tb."batchId"
      JOIN item_types i ON i.id = b."itemTypeId"
      JOIN units u ON u.id = b."unitId"
    )
    SELECT (
      SELECT (to_jsonb(t) || jsonb_build_object(
        'batches', COALESCE((
          SELECT jsonb_agg(l.item ORDER BY l."assignedAt", l.id) FROM loads l
        ), '[]'::jsonb),
        'volunteers', COALESCE((
          SELECT jsonb_agg(to_jsonb(tv) || jsonb_build_object(
            'application', to_jsonb(a) || jsonb_build_object(
              'user', jsonb_build_object(
                'id', u.id, 'fullName', u."fullName", 'email', u.email, 'phoneNumber', u."phoneNumber"
              ),
              'volunteerRole', jsonb_build_object('name', vr.name)
            )
          ) ORDER BY tv."assignedAt", tv.id)
          FROM trip_volunteers tv
          JOIN volunteer_applications a ON a.id = tv."applicationId"
          JOIN users u ON u.id = a."userId"
          JOIN volunteer_roles vr ON vr.id = a."volunteerRoleId"
          WHERE tv."tripId" = t.id
        ), '[]'::jsonb),
        'points', COALESCE((
          SELECT jsonb_agg(to_jsonb(p) || jsonb_build_object(
            'records', COALESCE((
              SELECT jsonb_agg(to_jsonb(r) || jsonb_build_object(
                'distributedQuantity', r."distributedQuantity"::text, 'tripBatch', l.item
              ) ORDER BY r."confirmedAt", r.id)
              FROM distribution_records r
              JOIN loads l ON l.id = r."tripBatchId"
              WHERE r."distributionPointId" = p.id AND r."tripId" = t.id
            ), '[]'::jsonb),
            'evidence', COALESCE((
              SELECT jsonb_agg(jsonb_build_object(
                'id', v.id, 'imageUrl', v."imageUrl", 'caption', v.caption
              ) ORDER BY v."uploadedAt", v.id)
              FROM evidence v
              WHERE v."tripId" = t.id AND v."distributionPointId" = p.id
                AND v."reviewStatus" = 'APPROVED' AND v."privacyConfirmed"
            ), '[]'::jsonb)
          ) ORDER BY p.position)
          FROM distribution_points p WHERE p."tripId" = t.id
        ), '[]'::jsonb)
      ))::text
      FROM target t
    ) AS trip
    FROM permitted
  `;
  if (!row)
    throw new ForbiddenException(
      'Organizer permission is required for this organization',
    );
  if (!row.trip) throw new NotFoundException('Trip not found');
  return JSON.parse(row.trip, reviveTripValue) as OrganizerTripDetails;
}
