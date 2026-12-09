import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, SystemRole, TransparencyEntityType } from '@prisma/client';
import {
  DistributionRepository,
  lockDistributionBatches,
} from './distribution.repository.js';
import {
  CreateDistributionDto,
  CreateDistributionsDto,
  UpdateDistributionPointDto,
} from './dto/index.js';
import type { AuthenticatedUser } from '../../common/types/authenticated-user.js';
import {
  DistributionPointStatus,
  TripVolunteerRole,
} from '../../common/enums/index.js';
import { PrismaService } from '../../database/prisma.service.js';
import { OrganizationAccessService } from '../organizations/organization-access.service.js';
import { TransparencyRepository } from '../transparency/transparency.repository.js';

@Injectable()
export class DistributionService {
  constructor(
    private readonly repository: DistributionRepository,
    private readonly prisma: PrismaService,
    private readonly organizationAccessService: OrganizationAccessService,
    private readonly transparencyRepo: TransparencyRepository,
  ) {}

  async createDistribution(
    actor: AuthenticatedUser,
    dto: CreateDistributionDto,
  ) {
    const tripBatch = await this.repository.findTripBatch(dto.tripBatchId);
    if (!tripBatch) {
      throw new NotFoundException('Trip batch assignment not found');
    }

    const point = await this.repository.findPoint(dto.distributionPointId);
    if (!point) {
      throw new NotFoundException('Distribution point not found');
    }

    if (tripBatch.tripId !== point.tripId) {
      throw new BadRequestException(
        'Trip batch and distribution point must belong to the same trip',
      );
    }

    const isLeader = await this.prisma.tripVolunteer.findFirst({
      where: {
        tripId: tripBatch.tripId,
        role: TripVolunteerRole.LEADER,
        application: {
          userId: actor.id,
        },
      },
    });

    if (actor.systemRole !== SystemRole.ADMIN && !isLeader) {
      await this.organizationAccessService.requireEventOrganizer(
        actor.id,
        tripBatch.eventId,
      );
    }

    const qtyDecimal = new Prisma.Decimal(dto.distributedQuantity);

    return this.prisma.$transaction(async (tx) => {
      await lockDistributionBatches(tx, [dto.tripBatchId]);
      const existingRecords = await tx.distributionRecord.findMany({
        where: { tripBatchId: dto.tripBatchId },
        select: { distributedQuantity: true },
      });
      const currentDistributed = existingRecords.reduce(
        (sum, record) => sum.plus(record.distributedQuantity),
        new Prisma.Decimal(0),
      );
      const newTotal = currentDistributed.plus(qtyDecimal);
      if (newTotal.greaterThan(tripBatch.batch.quantity)) {
        throw new BadRequestException(
          `Total distributed quantity (${newTotal}) would exceed the batch total quantity (${tripBatch.batch.quantity}). Already recorded: ${currentDistributed}`,
        );
      }

      const record = await this.repository.createRecord(
        {
          tripId: tripBatch.tripId,
          tripBatchId: dto.tripBatchId,
          distributionPointId: dto.distributionPointId,
          distributedQuantity: qtyDecimal,
          beneficiaryCount: dto.beneficiaryCount ?? 0,
          notes: dto.notes?.trim(),
          confirmedById: actor.id,
        },
        tx,
      );

      // Auto update distribution point to DISTRIBUTED
      await this.repository.updatePoint(
        point.id,
        {
          status: DistributionPointStatus.DISTRIBUTED,
          distributedAt: new Date(),
        },
        tx,
      );

      await this.transparencyRepo.append(tx, {
        eventId: tripBatch.eventId,
        actorId: actor.id,
        action: 'DISTRIBUTION_RECORDED',
        entityType: TransparencyEntityType.DISTRIBUTION_RECORD,
        entityId: record.id,
        newStatus: DistributionPointStatus.DISTRIBUTED,
        details: {
          pointName: point.name,
          quantity: dto.distributedQuantity,
          beneficiaries: dto.beneficiaryCount,
          batchCode: tripBatch.batch.batchCode,
        },
        isPublic: true,
      });

      return record;
    });
  }

  async createDistributions(
    actor: AuthenticatedUser,
    dto: CreateDistributionsDto,
  ) {
    const imageUrl = dto.evidence.imageUrl.trim();
    if (!imageUrl)
      throw new BadRequestException('Evidence image URL is required');
    const caption = dto.evidence.caption?.trim() || null;
    if (dto.evidence.privacyConfirmed !== true)
      throw new BadRequestException(
        'Evidence privacy confirmation is required',
      );
    const items = dto.items.map((item) => ({
      ...item,
      tripBatchId: item.tripBatchId.toLowerCase(),
    }));
    const tripBatchIds = items.map((item) => item.tripBatchId);
    if (
      !tripBatchIds.length ||
      new Set(tripBatchIds).size !== tripBatchIds.length
    ) {
      throw new BadRequestException('Provide each trip batch once');
    }
    const point = await this.repository.findPoint(dto.distributionPointId);
    if (!point) throw new NotFoundException('Distribution point not found');
    if (actor.systemRole !== SystemRole.ADMIN) {
      const leader = await this.prisma.tripVolunteer.findFirst({
        where: {
          tripId: point.tripId,
          role: TripVolunteerRole.LEADER,
          application: { userId: actor.id },
        },
        select: { id: true },
      });
      if (!leader)
        await this.organizationAccessService.requireEventOrganizer(
          actor.id,
          point.trip.eventId,
        );
    }

    return this.prisma.$transaction(
      async (tx) => {
        await lockDistributionBatches(tx, tripBatchIds);
        const assignments = await tx.tripBatch.findMany({
          where: { id: { in: tripBatchIds }, tripId: point.tripId },
          select: {
            id: true,
            batch: { select: { quantity: true, batchCode: true } },
          },
        });
        if (assignments.length !== items.length) {
          throw new BadRequestException(
            'All trip batches must belong to the distribution point trip',
          );
        }
        const byId = new Map(
          assignments.map((assignment) => [assignment.id, assignment.batch]),
        );
        const existing = await tx.distributionRecord.findMany({
          where: { tripBatchId: { in: tripBatchIds } },
        });
        const totals = new Map<string, Prisma.Decimal>();
        const atPoint = new Map<string, (typeof existing)[number]>();
        for (const record of existing) {
          totals.set(
            record.tripBatchId,
            (totals.get(record.tripBatchId) ?? new Prisma.Decimal(0)).plus(
              record.distributedQuantity,
            ),
          );
          if (record.distributionPointId === point.id)
            atPoint.set(record.tripBatchId, record);
        }

        const pending: Prisma.DistributionRecordCreateManyInput[] = [];
        for (const item of items) {
          const quantity = new Prisma.Decimal(item.distributedQuantity);
          const beneficiaries = item.beneficiaryCount ?? 0;
          const notes = item.notes?.trim() || null;
          const recorded = atPoint.get(item.tripBatchId);
          if (recorded) {
            if (
              !recorded.distributedQuantity.equals(quantity) ||
              recorded.beneficiaryCount !== beneficiaries ||
              (recorded.notes || null) !== notes
            ) {
              throw new ConflictException(
                'A different distribution is already recorded for this batch and point',
              );
            }
            continue;
          }
          const batch = byId.get(item.tripBatchId)!;
          if (
            (totals.get(item.tripBatchId) ?? new Prisma.Decimal(0))
              .plus(quantity)
              .greaterThan(batch.quantity)
          ) {
            throw new BadRequestException(
              `Distributed quantity exceeds the total for batch ${batch.batchCode}`,
            );
          }
          pending.push({
            tripId: point.tripId,
            tripBatchId: item.tripBatchId,
            distributionPointId: point.id,
            distributedQuantity: quantity,
            beneficiaryCount: beneficiaries,
            notes,
            confirmedById: actor.id,
          });
        }

        const anchorBatchId = [...tripBatchIds].sort()[0];
        const existingAnchor = atPoint.has(anchorBatchId);
        const logs: Prisma.TransparencyLogCreateManyInput[] = [];
        if (pending.length > 0) {
          const created = await tx.distributionRecord.createManyAndReturn({
            data: pending,
          });
          await this.repository.updatePoint(
            point.id,
            {
              status: DistributionPointStatus.DISTRIBUTED,
              distributedAt: new Date(),
            },
            tx,
          );
          for (const record of created) {
            atPoint.set(record.tripBatchId, record);
            logs.push({
              eventId: point.trip.eventId,
              actorId: actor.id,
              action: 'DISTRIBUTION_RECORDED',
              entityType: TransparencyEntityType.DISTRIBUTION_RECORD,
              entityId: record.id,
              newStatus: DistributionPointStatus.DISTRIBUTED,
              details: {
                pointName: point.name,
                quantity: record.distributedQuantity.toNumber(),
                beneficiaries: record.beneficiaryCount,
                batchCode: byId.get(record.tripBatchId)!.batchCode,
              },
              isPublic: true,
            });
          }
        }

        // Anchor the photo to the same record even if the batch order changes on retry.
        const recordId = atPoint.get(anchorBatchId)!.id;
        const evidenceKey = {
          distributionRecordId: recordId,
          uploadedById: actor.id,
          imageUrl,
          caption,
          privacyConfirmed: true,
        };
        let evidence = existingAnchor
          ? await tx.evidence.findFirst({ where: evidenceKey })
          : null;
        if (!evidence) {
          evidence = await tx.evidence.create({
            data: {
              ...evidenceKey,
              tripId: point.tripId,
              distributionPointId: point.id,
              mimeType: 'image/jpeg',
              sizeBytes: 0,
            },
          });
          logs.push({
            eventId: point.trip.eventId,
            actorId: actor.id,
            action: 'EVIDENCE_SUBMITTED',
            entityType: TransparencyEntityType.EVIDENCE,
            entityId: evidence.id,
            evidenceId: evidence.id,
            newStatus: evidence.reviewStatus,
            details: {
              tripCode: point.trip.tripCode,
              pointName: point.name,
              caption,
            },
            isPublic: false,
          });
        }
        if (logs.length > 0)
          await tx.transparencyLog.createMany({ data: logs });
        return {
          records: tripBatchIds.map((id) => atPoint.get(id)!),
          evidence,
        };
      },
      { timeout: 15_000 },
    );
  }

  async getDistributionById(actor: AuthenticatedUser, id: string) {
    const record = await this.repository.findRecordById(id);
    if (!record) {
      throw new NotFoundException('Distribution record not found');
    }
    return record;
  }

  async getDistributionsByTrip(actor: AuthenticatedUser, tripId: string) {
    return this.repository.findRecordsByTrip(tripId);
  }

  async updatePoint(
    actor: AuthenticatedUser,
    id: string,
    dto: UpdateDistributionPointDto,
  ) {
    const point = await this.repository.findPoint(id);
    if (!point) {
      throw new NotFoundException('Distribution point not found');
    }

    const isLeader = await this.prisma.tripVolunteer.findFirst({
      where: {
        tripId: point.tripId,
        role: TripVolunteerRole.LEADER,
        application: {
          userId: actor.id,
        },
      },
    });

    if (actor.systemRole !== SystemRole.ADMIN && !isLeader) {
      await this.organizationAccessService.requireEventOrganizer(
        actor.id,
        point.trip.eventId,
      );
    }

    return this.prisma.$transaction(async (tx) => {
      const updated = await this.repository.updatePoint(
        id,
        {
          status: dto.status,
          arrivedAt:
            dto.status === DistributionPointStatus.ARRIVED
              ? new Date()
              : point.arrivedAt,
          distributedAt:
            dto.status === DistributionPointStatus.DISTRIBUTED
              ? new Date()
              : point.distributedAt,
          skippedReason:
            dto.status === DistributionPointStatus.SKIPPED
              ? dto.skippedReason
              : point.skippedReason,
        },
        tx,
      );

      await this.transparencyRepo.append(tx, {
        eventId: point.trip.eventId,
        actorId: actor.id,
        action: `POINT_${dto.status}`,
        entityType: TransparencyEntityType.DISTRIBUTION_POINT,
        entityId: point.id,
        oldStatus: point.status,
        newStatus: dto.status,
        details: {
          pointName: point.name,
          skippedReason: dto.skippedReason,
        },
        isPublic: true,
      });

      return updated;
    });
  }
}
