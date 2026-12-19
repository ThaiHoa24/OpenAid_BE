import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { SystemRole, TransparencyEntityType } from '@prisma/client';
import { CreateEvidenceDto, ReviewEvidenceDto } from './dto/index.js';
import type { AuthenticatedUser } from '../../common/types/authenticated-user.js';
import { EvidenceReviewStatus } from '../../common/enums/index.js';
import { PrismaService } from '../../database/prisma.service.js';
import { OrganizationAccessService } from '../organizations/organization-access.service.js';
import { TransparencyRepository } from '../transparency/transparency.repository.js';

@Injectable()
export class EvidenceService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly organizationAccessService: OrganizationAccessService,
    private readonly transparencyRepo: TransparencyRepository,
  ) {}

  async createEvidence(actor: AuthenticatedUser, dto: CreateEvidenceDto) {
    const trip = await this.prisma.trip.findUnique({
      where: { id: dto.tripId },
      include: { points: true },
    });
    if (!trip) {
      throw new NotFoundException('Trip not found');
    }

    if (actor.systemRole !== SystemRole.ADMIN) {
      let isOrganizer = false;
      try {
        await this.organizationAccessService.requireEventOrganizer(
          actor.id,
          trip.eventId,
        );
        isOrganizer = true;
      } catch {
        isOrganizer = false;
      }

      const isTripVolunteer = await this.prisma.tripVolunteer.findFirst({
        where: {
          tripId: trip.id,
          application: {
            userId: actor.id,
          },
        },
      });

      if (!isOrganizer && !isTripVolunteer) {
        throw new ForbiddenException(
          'Chỉ Organizer hoặc Tình nguyện viên tham gia chuyến xe mới có quyền tải lên bằng chứng',
        );
      }
    }

    const point = trip.points.find((p) => p.id === dto.distributionPointId);
    if (!point) {
      throw new BadRequestException(
        'Distribution point does not belong to this trip',
      );
    }

    if (dto.distributionRecordId) {
      const record = await this.prisma.distributionRecord.findUnique({
        where: { id: dto.distributionRecordId },
      });
      if (!record || record.tripId !== dto.tripId) {
        throw new BadRequestException(
          'Distribution record does not belong to this trip',
        );
      }
    }

    if (!dto.imageUrl?.trim()) {
      throw new BadRequestException('Vui lòng cung cấp đường dẫn ảnh bằng chứng');
    }

    const imageUrl = dto.imageUrl.trim();
    const mimeType = dto.mimeType || 'image/jpeg';
    const sizeBytes = dto.sizeBytes ?? 0;

    return this.prisma.$transaction(async (tx) => {
      const evidence = await tx.evidence.create({
        data: {
          tripId: dto.tripId,
          distributionPointId: dto.distributionPointId,
          distributionRecordId: dto.distributionRecordId,
          uploadedById: actor.id,
          imageUrl,
          mimeType,
          sizeBytes,
          caption: dto.caption?.trim(),
          privacyConfirmed: dto.privacyConfirmed,
          reviewStatus: EvidenceReviewStatus.PENDING,
        },
        include: {
          point: true,
          uploadedBy: {
            select: {
              id: true,
              fullName: true,
              email: true,
            },
          },
        },
      });

      await this.transparencyRepo.append(tx, {
        eventId: trip.eventId,
        actorId: actor.id,
        action: 'EVIDENCE_SUBMITTED',
        entityType: TransparencyEntityType.EVIDENCE,
        entityId: evidence.id,
        newStatus: EvidenceReviewStatus.PENDING,
        evidenceId: evidence.id,
        details: {
          tripCode: trip.tripCode,
          pointName: point.name,
          caption: dto.caption,
        },
        isPublic: false,
      });

      return evidence;
    });
  }

  async getEvidenceByTrip(actor: AuthenticatedUser, tripId: string) {
    const trip = await this.prisma.trip.findUnique({
      where: { id: tripId },
      select: {
        volunteers: {
          where: { application: { userId: actor.id } },
          select: { id: true }, take: 1,
        },
        event: {
          select: {
            organization: {
              select: {
                members: {
                  where: { userId: actor.id, role: 'ORGANIZER' },
                  select: { id: true }, take: 1,
                },
              },
            },
          },
        },
      },
    });
    if (!trip) throw new NotFoundException('Trip not found');
    if (
      actor.systemRole !== SystemRole.ADMIN &&
      !trip.event.organization.members.length &&
      !trip.volunteers.length
    ) {
      throw new ForbiddenException(
        'Chỉ Organizer hoặc Tình nguyện viên tham gia chuyến xe mới có quyền xem bằng chứng nội bộ',
      );
    }

    return this.prisma.evidence.findMany({
      where: { tripId },
      include: {
        trip: {
          select: {
            id: true,
            tripCode: true,
            eventId: true,
            vehicle: true,
          },
        },
        point: true,
        record: true,
        uploadedBy: {
          select: {
            id: true,
            fullName: true,
            email: true,
          },
        },
      },
      orderBy: { uploadedAt: 'desc' },
    });
  }

  async reviewEvidence(
    actor: AuthenticatedUser,
    id: string,
    dto: ReviewEvidenceDto,
  ) {
    const evidence = await this.prisma.evidence.findUnique({
      where: { id },
      include: {
        trip: true,
        point: true,
      },
    });
    if (!evidence) {
      throw new NotFoundException('Evidence not found');
    }

    if (actor.systemRole !== SystemRole.ADMIN) {
      await this.organizationAccessService.requireEventOrganizer(
        actor.id,
        evidence.trip.eventId,
      );
    }

    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.evidence.update({
        where: { id },
        data: {
          reviewStatus: dto.status,
          reviewedById: actor.id,
          reviewedAt: new Date(),
          reviewNote: dto.note?.trim(),
        },
      });

      await this.transparencyRepo.append(tx, {
        eventId: evidence.trip.eventId,
        actorId: actor.id,
        action: `EVIDENCE_${dto.status}`,
        entityType: TransparencyEntityType.EVIDENCE,
        entityId: evidence.id,
        oldStatus: evidence.reviewStatus,
        newStatus: dto.status,
        evidenceId: evidence.id,
        details: {
          note: dto.note,
          caption: evidence.caption,
        },
        isPublic: dto.status === EvidenceReviewStatus.APPROVED,
      });

      return updated;
    });
  }
}
