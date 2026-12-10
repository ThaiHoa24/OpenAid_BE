import {
  Prisma,
  type BatchStatus,
  type EventStatus,
  type TripStatus,
} from '@prisma/client';
import type { PrismaService } from '../../database/prisma.service.js';

interface EventLabel {
  id: string;
  title: string;
  status: EventStatus;
  organizationId: string;
}

export interface OrganizerSummary {
  eventsCount: number;
  publishedEventsCount: number;
  donationsCount: number;
  pendingDonationsCount: number;
  batchesCount: number;
  readyBatchesCount: number;
  tripsCount: number;
  tripsInTransitCount: number;
  pendingApplicationsCount: number;
  pendingEvidencesCount: number;
  readyBatches: {
    id: string;
    batchCode: string;
    status: BatchStatus;
    quantity: Prisma.Decimal;
    itemType: { name: string };
    unit: { name: string };
    event: EventLabel;
  }[];
  activeTrips: {
    id: string;
    tripCode: string;
    vehicle: string | null;
    status: TripStatus;
    event: EventLabel;
    _count: { points: number };
  }[];
}

type OrganizerSummaryRow = Omit<OrganizerSummary, 'readyBatches'> & {
  readyBatches: (Omit<OrganizerSummary['readyBatches'][number], 'quantity'> & {
    quantity: string;
  })[];
};

export async function readOrganizerSummary(
  prisma: PrismaService,
  organizationId: string,
): Promise<OrganizerSummary> {
  const [summary] = await prisma.$queryRaw<OrganizerSummaryRow[]>`
    WITH campaigns AS (
      SELECT id, status, title, "organizationId"
      FROM events
      WHERE "organizationId" = ${organizationId}::uuid
    ),
    event_totals AS (
      SELECT count(*)::float8 AS "eventsCount",
             (count(*) FILTER (WHERE status = 'PUBLISHED'))::float8 AS "publishedEventsCount"
      FROM campaigns
    ),
    donation_totals AS (
      SELECT count(*)::float8 AS "donationsCount",
             (count(*) FILTER (WHERE d.status = 'PENDING'))::float8 AS "pendingDonationsCount"
      FROM donations d JOIN campaigns e ON e.id = d."eventId"
    ),
    batch_totals AS (
      SELECT count(*)::float8 AS "batchesCount",
             (count(*) FILTER (WHERE b.status = 'READY'))::float8 AS "readyBatchesCount"
      FROM batches b JOIN campaigns e ON e.id = b."eventId"
    ),
    trip_totals AS (
      SELECT count(*)::float8 AS "tripsCount",
             (count(*) FILTER (WHERE t.status = 'IN_TRANSIT'))::float8 AS "tripsInTransitCount"
      FROM trips t JOIN campaigns e ON e.id = t."eventId"
    ),
    ready_batches AS (
      SELECT b.id, b."createdAt",
             jsonb_build_object(
               'id', b.id,
               'batchCode', b."batchCode",
               'status', b.status,
               'quantity', b.quantity::text,
               'itemType', jsonb_build_object('name', i.name),
               'unit', jsonb_build_object('name', u.name),
               'event', to_jsonb(e)
             ) AS item
      FROM batches b
      JOIN campaigns e ON e.id = b."eventId"
      JOIN item_types i ON i.id = b."itemTypeId"
      JOIN units u ON u.id = b."unitId"
      WHERE b.status IN ('READY', 'ASSIGNED')
      ORDER BY b."createdAt" DESC, b.id DESC
      LIMIT 4
    ),
    active_trips AS (
      SELECT t.id, t."departureDate", t."tripCode", t.vehicle, t.status, to_jsonb(e) AS event
      FROM trips t JOIN campaigns e ON e.id = t."eventId"
      WHERE t.status IN ('SCHEDULED', 'PREPARING', 'IN_TRANSIT')
      ORDER BY t."departureDate" DESC, t.id DESC
      LIMIT 4
    )
    SELECT event_totals.*, donation_totals.*, batch_totals.*, trip_totals.*,
           (SELECT count(*)::float8
            FROM volunteer_applications a JOIN campaigns e ON e.id = a."eventId"
            WHERE a.status = 'PENDING') AS "pendingApplicationsCount",
           (SELECT count(*)::float8
            FROM evidence v
            JOIN trips t ON t.id = v."tripId"
            JOIN campaigns e ON e.id = t."eventId"
            WHERE v."reviewStatus" = 'PENDING') AS "pendingEvidencesCount",
           COALESCE((
             SELECT jsonb_agg(b.item ORDER BY b."createdAt" DESC, b.id DESC)
             FROM ready_batches b
           ), '[]'::jsonb) AS "readyBatches",
           COALESCE((
             SELECT jsonb_agg(
               jsonb_build_object(
                 'id', t.id,
                 'tripCode', t."tripCode",
                 'vehicle', t.vehicle,
                 'status', t.status,
                 'event', t.event,
                 '_count', jsonb_build_object(
                   'points', (SELECT count(*) FROM distribution_points p WHERE p."tripId" = t.id)
                 )
               ) ORDER BY t."departureDate" DESC, t.id DESC
             )
             FROM active_trips t
           ), '[]'::jsonb) AS "activeTrips"
    FROM event_totals CROSS JOIN donation_totals CROSS JOIN batch_totals CROSS JOIN trip_totals
  `;

  return {
    ...summary,
    readyBatches: summary.readyBatches.map((batch) => ({
      ...batch,
      quantity: new Prisma.Decimal(batch.quantity),
    })),
  };
}
