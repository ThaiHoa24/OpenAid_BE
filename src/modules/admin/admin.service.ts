import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../database/prisma.service.js';
import { PaginationDto } from '../../common/dto/pagination.dto.js';
import type { AuthenticatedUser } from '../../common/types/authenticated-user.js';
import {
  AdminEventQueryDto,
  AdminOrganizationQueryDto,
  AdminUserQueryDto,
  ModerateEventStatusDto,
  ReviewOrganizationDto,
  SetUserActiveDto,
} from './dto/index.js';
import {
  EventStatus,
  OrgStatus,
  TransparencyEntityType,
} from '../../common/enums/index.js';
import { TransparencyRepository } from '../transparency/transparency.repository.js';
import { EVENT_DETAIL_INCLUDE } from '../events/events.repository.js';
import { readAdminDashboard } from './admin-dashboard.query.js';
import { readAdminEventPage } from './admin-events.query.js';

function searchTerm(search?: string) {
  return search?.trim().replace(/[\\%_]/g, '\\$&');
}

function adminPage<T>(
  items: T[],
  query: PaginationDto,
  counts: Record<string, number>,
  statuses?: string[],
) {
  const all = Object.values(counts).reduce((sum, count) => sum + count, 0);
  const total = statuses
    ? statuses.reduce((sum, status) => sum + (counts[status] ?? 0), 0)
    : all;
  const { skip, take } = query;
  return {
    items,
    counts: { ...counts, ALL: all },
    total,
    skip,
    take,
    nextSkip: skip + take < total ? skip + take : null,
  };
}

@Injectable()
export class AdminService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly transparencyRepo: TransparencyRepository = new TransparencyRepository(prisma),
  ) {}

  getDashboardSummary() {
    return readAdminDashboard(this.prisma);
  }

  async getOrganizationsPage(query: AdminOrganizationQueryDto) {
    const term = searchTerm(query.search);
    const search: Prisma.OrganizationWhereInput = term
      ? {
          OR: [
            { name: { contains: term, mode: 'insensitive' } },
            { email: { contains: term, mode: 'insensitive' } },
            { address: { contains: term, mode: 'insensitive' } },
          ],
        }
      : {};
    const statuses = query.status === 'DISABLED'
      ? [OrgStatus.SUSPENDED, OrgStatus.REJECTED]
      : query.status ? [query.status] : undefined;
    const [items, groups] = await Promise.all([
      this.prisma.organization.findMany({
        where: { ...search, status: statuses && { in: statuses } },
        skip: query.skip,
        take: query.take,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        select: {
          id: true,
          name: true,
          description: true,
          email: true,
          phoneNumber: true,
          address: true,
          status: true,
          createdAt: true,
          _count: { select: { events: true, members: true } },
        },
      }),
      this.prisma.organization.groupBy({
        by: ['status'],
        where: search,
        _count: { _all: true },
      }),
    ]);
    const counts = Object.fromEntries(groups.map((row) => [row.status, row._count._all]));
    return adminPage(items, query, counts, statuses);
  }

  async getPendingOrganizations(query: PaginationDto) {
    return this.prisma.organization.findMany({
      where: { status: OrgStatus.PENDING },
      skip: query.skip,
      take: query.take,
      orderBy: { createdAt: 'desc' },
    });
  }

  async reviewOrganization(
    actor: AuthenticatedUser,
    id: string,
    dto: ReviewOrganizationDto,
  ) {
    const org = await this.prisma.organization.findUnique({ where: { id } });
    if (!org) {
      throw new NotFoundException('Organization not found');
    }

    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.organization.update({
        where: { id },
        data: {
          status: dto.status,
          rejectionReason:
            dto.status === OrgStatus.REJECTED || dto.status === OrgStatus.SUSPENDED
              ? dto.rejectionReason?.trim() || null
              : null,
          reviewedById: actor.id,
          reviewedAt: new Date(),
        },
      });

      await this.transparencyRepo.append(tx, {
        actorId: actor.id,
        action: 'ORGANIZATION_REVIEWED',
        entityType: TransparencyEntityType.ORGANIZATION,
        entityId: org.id,
        oldStatus: org.status,
        newStatus: dto.status,
        details: {
          organizationName: org.name,
          organizationCode: org.code,
          previousStatus: org.status,
          newStatus: dto.status,
          ...(dto.rejectionReason?.trim()
            ? { reason: dto.rejectionReason.trim() }
            : {}),
        },
        isPublic: true,
      });

      return updated;
    });
  }

  async getUsersPage(query: AdminUserQueryDto) {
    const term = searchTerm(query.search);
    const search: Prisma.UserWhereInput = term
      ? {
          OR: [
            { fullName: { contains: term, mode: 'insensitive' } },
            { email: { contains: term, mode: 'insensitive' } },
            { phoneNumber: { contains: term, mode: 'insensitive' } },
          ],
        }
      : {};
    const isActive = query.status ? query.status === 'ACTIVE' : undefined;
    const [items, groups] = await Promise.all([
      this.getAllUsers(query, { ...search, isActive }),
      this.prisma.user.groupBy({
        by: ['isActive'],
        where: search,
        _count: { _all: true },
      }),
    ]);
    const counts = Object.fromEntries(
      groups.map((row) => [row.isActive ? 'ACTIVE' : 'DISABLED', row._count._all]),
    );
    return adminPage(items, query, counts, query.status && [query.status]);
  }

  async getAllUsers(query: PaginationDto, where?: Prisma.UserWhereInput) {
    return this.prisma.user.findMany({
      where,
      skip: query.skip,
      take: query.take,
      select: {
        id: true,
        email: true,
        fullName: true,
        phoneNumber: true,
        avatarUrl: true,
        systemRole: true,
        isActive: true,
        createdAt: true,
        memberships: {
          select: {
            role: true,
            organizationId: true,
            organization: {
              select: {
                id: true,
                name: true,
                status: true,
              },
            },
          },
        },
        _count: {
          select: {
            volunteerApplications: true,
            donations: true,
          },
        },
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    });
  }

  async toggleUserActive(
    actor: AuthenticatedUser,
    id: string,
    dto: SetUserActiveDto,
  ) {
    if (actor.id === id && !dto.isActive) {
      throw new BadRequestException(
        'Admin không được tự khóa tài khoản của chính mình',
      );
    }

    const user = await this.prisma.user.findUnique({ where: { id } });
    if (!user) {
      throw new NotFoundException('User not found');
    }

    return this.prisma.user.update({
      where: { id },
      data: { isActive: dto.isActive },
      select: {
        id: true,
        email: true,
        fullName: true,
        isActive: true,
        systemRole: true,
      },
    });
  }

  private normalizeEventStatus(status: string): EventStatus {
    if (status === 'COMPLETED' || status === 'SUSPENDED') {
      return EventStatus.CLOSED;
    }
    return status as EventStatus;
  }

  async getEventsPage(query: AdminEventQueryDto) {
    const status = query.status && this.normalizeEventStatus(query.status);
    const { items, counts } = await readAdminEventPage(this.prisma, query, status);
    return adminPage(items, query, counts, status && [status]);
  }

  async getEventDetail(id: string) {
    const event = await this.prisma.event.findUnique({
      where: { id },
      include: EVENT_DETAIL_INCLUDE,
    });
    if (!event) throw new NotFoundException('Event not found');
    return event;
  }

  async getAllEvents(query: AdminEventQueryDto) {
    const where: Prisma.EventWhereInput = {};

    if (query.organizationId) {
      where.organizationId = query.organizationId;
    }

    if (query.status) {
      where.status = this.normalizeEventStatus(query.status);
    }

    if (query.search?.trim()) {
      const term = query.search.trim();
      where.OR = [
        { title: { contains: term, mode: 'insensitive' } },
        { description: { contains: term, mode: 'insensitive' } },
        { location: { contains: term, mode: 'insensitive' } },
        { organization: { name: { contains: term, mode: 'insensitive' } } },
      ];
    }

    return this.prisma.event.findMany({
      where,
      skip: query.skip,
      take: query.take,
      orderBy: { createdAt: 'desc' },
      include: {
        organization: {
          select: {
            id: true,
            name: true,
            code: true,
            description: true,
            email: true,
            phoneNumber: true,
            address: true,
            status: true,
          },
        },
        createdBy: {
          select: {
            id: true,
            email: true,
            fullName: true,
            phoneNumber: true,
            avatarUrl: true,
            systemRole: true,
            isActive: true,
          },
        },
        reviewedBy: {
          select: {
            id: true,
            email: true,
            fullName: true,
          },
        },
        volunteerRoles: true,
        donationNeeds: {
          include: {
            itemType: true,
            unit: true,
          },
        },
        _count: {
          select: {
            donations: true,
            volunteerApplications: true,
            trips: true,
          },
        },
      },
    });
  }

  async moderateEventStatus(
    actor: AuthenticatedUser,
    id: string,
    dto: ModerateEventStatusDto,
  ) {
    const event = await this.prisma.event.findUnique({
      where: { id },
      include: { organization: true },
    });

    if (!event) {
      throw new NotFoundException('Event not found');
    }

    const targetStatus = this.normalizeEventStatus(dto.status);

    if (event.status === targetStatus && dto.status !== 'SUSPENDED') {
      throw new BadRequestException(
        `Event is already in status ${targetStatus}`,
      );
    }

    if (targetStatus === EventStatus.PUBLISHED) {
      if (!event.organization || event.organization.status !== OrgStatus.APPROVED) {
        throw new ForbiddenException(
          'The organization must be approved before publishing events',
        );
      }
    }

    const isApprovalDecision =
      event.status === EventStatus.PENDING_APPROVAL &&
      (targetStatus === EventStatus.PUBLISHED ||
        targetStatus === EventStatus.REJECTED);

    const updateData: Prisma.EventUpdateInput = {
      status: targetStatus,
    };

    if (targetStatus === EventStatus.PUBLISHED) {
      updateData.reviewedBy = { connect: { id: actor.id } };
      updateData.reviewedAt = new Date();
      updateData.rejectionReason = null;
    } else if (targetStatus === EventStatus.REJECTED) {
      updateData.reviewedBy = { connect: { id: actor.id } };
      updateData.reviewedAt = new Date();
      updateData.rejectionReason = dto.reason?.trim() || 'Không đạt yêu cầu kiểm duyệt của quản trị viên';
    } else if (
      (targetStatus === EventStatus.CANCELLED || dto.status === 'SUSPENDED') &&
      dto.reason?.trim()
    ) {
      updateData.rejectionReason = dto.reason.trim();
    }

    const auditAction =
      isApprovalDecision && targetStatus === EventStatus.PUBLISHED
        ? 'EVENT_APPROVED_BY_ADMIN'
        : isApprovalDecision && targetStatus === EventStatus.REJECTED
          ? 'EVENT_REJECTED_BY_ADMIN'
          : dto.status === 'SUSPENDED'
            ? 'EVENT_SUSPENDED_BY_ADMIN'
            : 'EVENT_MODERATED_BY_ADMIN';

    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.event.update({
        where: { id },
        data: updateData,
        include: {
          organization: {
            select: {
              id: true,
              name: true,
              code: true,
              description: true,
              email: true,
              phoneNumber: true,
              address: true,
              status: true,
            },
          },
          createdBy: {
            select: {
              id: true,
              email: true,
              fullName: true,
              phoneNumber: true,
              avatarUrl: true,
            },
          },
          reviewedBy: {
            select: {
              id: true,
              email: true,
              fullName: true,
            },
          },
          volunteerRoles: true,
          donationNeeds: {
            include: {
              itemType: true,
              unit: true,
            },
          },
        },
      });

      await this.transparencyRepo.append(tx, {
        eventId: event.id,
        actorId: actor.id,
        action: auditAction,
        entityType: TransparencyEntityType.EVENT,
        entityId: event.id,
        oldStatus: event.status,
        newStatus: targetStatus,
        details: {
          previousStatus: event.status,
          newStatus: targetStatus,
          moderationAction: dto.status,
          ...(dto.reason?.trim() ? { reason: dto.reason.trim() } : {}),
        },
        isPublic:
          targetStatus === EventStatus.PUBLISHED ||
          event.status === EventStatus.PUBLISHED,
      });

      return updated;
    });
  }
}
