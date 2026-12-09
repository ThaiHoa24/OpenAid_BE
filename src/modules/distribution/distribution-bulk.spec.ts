import { BadRequestException, ConflictException } from '@nestjs/common';
import { Prisma, SystemRole } from '@prisma/client';
import { describe, expect, it, vi } from 'vitest';
import type { AuthenticatedUser } from '../../common/types/authenticated-user.js';
import type { PrismaService } from '../../database/prisma.service.js';
import type { OrganizationAccessService } from '../organizations/organization-access.service.js';
import type { TransparencyRepository } from '../transparency/transparency.repository.js';
import type { DistributionRepository } from './distribution.repository.js';
import { DistributionService } from './distribution.service.js';

const actor: AuthenticatedUser = {
  id: 'organizer-id',
  fullName: 'Organizer',
  email: 'organizer@example.test',
  systemRole: SystemRole.USER,
};
const point = {
  id: 'point',
  tripId: 'trip',
  name: 'Point',
  trip: { eventId: 'event', tripCode: 'TRP-1' },
};
const input = {
  distributionPointId: point.id,
  items: [
    { tripBatchId: 'batch-b', distributedQuantity: 2, notes: 'Invoice' },
    { tripBatchId: 'batch-a', distributedQuantity: 3 },
  ],
  evidence: {
    imageUrl: 'https://example.test/photo.jpg',
    privacyConfirmed: true,
  },
};

function setup() {
  const records: (Prisma.DistributionRecordCreateManyInput & {
    id: string;
    distributedQuantity: Prisma.Decimal;
  })[] = [];
  const photos: { id: string; reviewStatus: string }[] = [];
  const tx = {
    $queryRaw: vi.fn(),
    tripBatch: {
      findMany: vi.fn().mockResolvedValue(
        ['batch-a', 'batch-b'].map((id) => ({
          id,
          batch: { batchCode: id, quantity: new Prisma.Decimal(10) },
        })),
      ),
    },
    distributionRecord: {
      findMany: vi.fn(async () => records.slice()),
      createManyAndReturn: vi.fn(
        async ({
          data,
        }: {
          data: Prisma.DistributionRecordCreateManyInput[];
        }) => {
          const inserted = data.map((row) => ({
            ...row,
            id: row.tripBatchId,
            distributedQuantity: new Prisma.Decimal(row.distributedQuantity),
          }));
          records.push(...inserted);
          return inserted;
        },
      ),
    },
    evidence: {
      findFirst: vi.fn(async () => photos[0] ?? null),
      create: vi.fn(async () => {
        const photo = { id: 'evidence', reviewStatus: 'PENDING' };
        photos.push(photo);
        return photo;
      }),
    },
    transparencyLog: { createMany: vi.fn() },
  };
  const repository = {
    findPoint: vi.fn(async () => point),
    updatePoint: vi.fn(),
  };
  const access = { requireEventOrganizer: vi.fn() };
  const transaction = vi.fn(
    async (run: (client: typeof tx) => Promise<unknown>) => run(tx),
  );
  const prisma = {
    $transaction: transaction,
    tripVolunteer: { findFirst: vi.fn().mockResolvedValue(null) },
  };
  const service = new DistributionService(
    repository as unknown as DistributionRepository,
    prisma as unknown as PrismaService,
    access as unknown as OrganizationAccessService,
    {} as TransparencyRepository,
  );
  return { service, tx, records, photos, repository, transaction, access };
}

describe('Batch distribution at one point', () => {
  it('saves all records and evidence in one transaction, and replays without new records or logs', async () => {
    const { service, tx, repository, transaction, access } = setup();
    const result = await service.createDistributions(actor, input);
    const replay = await service.createDistributions(actor, {
      ...input,
      items: [...input.items].reverse(),
    });

    expect(transaction).toHaveBeenCalledTimes(2);
    expect(access.requireEventOrganizer).toHaveBeenCalledWith(
      actor.id,
      point.trip.eventId,
    );
    expect(tx.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(
      tx.distributionRecord.findMany.mock.invocationCallOrder[0],
    );
    expect(tx.distributionRecord.createManyAndReturn).toHaveBeenCalledTimes(1);
    expect(repository.updatePoint).toHaveBeenCalledTimes(1);
    expect(tx.evidence.findFirst).toHaveBeenCalledTimes(1);
    expect(tx.evidence.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ distributionRecordId: 'batch-a' }),
      }),
    );
    expect(tx.evidence.create).toHaveBeenCalledTimes(1);
    expect(tx.transparencyLog.createMany).toHaveBeenCalledTimes(1);
    expect(replay.records.map((record) => record.id)).toEqual(
      result.records.map((record) => record.id).reverse(),
    );
    expect(replay.evidence.id).toBe(result.evidence.id);
  });

  it('rejects an invalid quantity before writing any part of the request', async () => {
    const { service, tx, repository } = setup();
    await expect(
      service.createDistributions(actor, {
        ...input,
        items: [input.items[0], { ...input.items[1], distributedQuantity: 11 }],
      }),
    ).rejects.toThrow(BadRequestException);
    expect(tx.distributionRecord.createManyAndReturn).not.toHaveBeenCalled();
    expect(repository.updatePoint).not.toHaveBeenCalled();
    expect(tx.evidence.create).not.toHaveBeenCalled();
  });

  it('rejects a retry with a different quantity for the same batch and point', async () => {
    const { service, tx } = setup();
    await service.createDistributions(actor, input);
    await expect(
      service.createDistributions(actor, {
        ...input,
        items: [{ ...input.items[0], distributedQuantity: 4 }, input.items[1]],
      }),
    ).rejects.toThrow(ConflictException);
    expect(tx.distributionRecord.createManyAndReturn).toHaveBeenCalledTimes(1);
  });
});
