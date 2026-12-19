import { Prisma } from '@prisma/client';
import type { PrismaService } from '../../database/prisma.service.js';

type ProgressRow = {
  kind: 'role' | 'need';
  id: string;
  approved: number;
  pledged: number;
  received: number;
  distributed: number;
};

// Aggregate before joining inventory. A donation must never multiply a stock balance.
export async function readEventProgress(
  prisma: PrismaService,
  eventIds: string[],
) {
  const approved = new Map<string, number>();
  const needs = new Map<string, ProgressRow>();
  if (eventIds.length) {
    const ids = Prisma.join(eventIds.map((id) => Prisma.sql`${id}::uuid`));
    const rows = await prisma.$queryRaw<ProgressRow[]>`
      WITH totals AS (
        SELECT "donationNeedId", SUM(quantity) AS pledged, SUM("receivedQuantity") AS received
        FROM donations
        WHERE "eventId" IN (${ids}) AND status NOT IN ('CANCELLED', 'REJECTED')
        GROUP BY "donationNeedId"
      )
      SELECT 'need' AS kind, n.id, 0 AS approved,
        COALESCE(t.pledged, 0)::float8 AS pledged,
        COALESCE(i."receivedQuantity", t.received, 0)::float8 AS received,
        COALESCE(i."distributedQuantity", 0)::float8 AS distributed
      FROM donation_needs n
      LEFT JOIN totals t ON t."donationNeedId" = n.id
      LEFT JOIN inventories i ON i."eventId" = n."eventId"
        AND i."itemTypeId" = n."itemTypeId" AND i."unitId" = n."unitId"
      WHERE n."eventId" IN (${ids})
      UNION ALL
      SELECT 'role', "volunteerRoleId", COUNT(*)::int, 0, 0, 0
      FROM volunteer_applications
      WHERE "eventId" IN (${ids}) AND status = 'APPROVED'
      GROUP BY "volunteerRoleId"
    `;
    for (const row of rows) {
      if (row.kind === 'role') approved.set(row.id, row.approved);
      else needs.set(row.id, row);
    }
  }

  return {
    role: <T extends { id: string }>(role: T) => ({
      ...role,
      approvedQuantity: approved.get(role.id) ?? 0,
    }),
    need: <T extends { id: string }>(need: T) => {
      const row = needs.get(need.id);
      return {
        ...need,
        pledgedQuantity: row?.pledged ?? 0,
        receivedQuantity: row?.received ?? 0,
        distributedQuantity: row?.distributed ?? 0,
      };
    },
  };
}
