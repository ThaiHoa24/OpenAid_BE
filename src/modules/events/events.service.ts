import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, TransparencyEntityType } from '@prisma/client';
import { EventsRepository } from './events.repository.js';
import {
  ChangeEventStatusDto,
  CreateEventDto,
  EventDiscoveryQueryDto,
  EventQueryDto,
  UpdateEventDto,
  DonationNeedInputDto,
  UpdateDonationNeedDto,
  VolunteerRoleInputDto,
  UpdateVolunteerRoleDto,
} from './dto/index.js';
import { EventStatus, OrgStatus, SystemRole } from '../../common/enums/index.js';
import type { AuthenticatedUser } from '../../common/types/authenticated-user.js';
import { PrismaService } from '../../database/prisma.service.js';
import { OrganizationAccessService } from '../organizations/organization-access.service.js';
import { TransparencyRepository } from '../transparency/transparency.repository.js';

function eventTextFilters({
  search,
  area,
}: Pick<EventQueryDto, 'search' | 'area'>): Prisma.EventWhereInput {
  const where: Prisma.EventWhereInput = {};
  const term = search?.trim();
  const location = area?.trim();
  if (term) {
    const match = { contains: term, mode: 'insensitive' } as const;
    where.OR = [{ title: match }, { description: match }, { location: match }];
  }
  if (location) {
    where.location = { contains: location, mode: 'insensitive' };
  }
  return where;
}

@Injectable()
export class EventsService {
  constructor(
    private readonly repository: EventsRepository,
    private readonly prisma: PrismaService,
    private readonly organizationAccessService: OrganizationAccessService,
    private readonly transparencyRepo: TransparencyRepository,
  ) {}


  /**
   * US-07 & US-08: Khởi tạo Chiến dịch Cứu trợ (Event DRAFT)
   * kèm cấu hình Vị trí tuyển TNV (VolunteerRole) và Nhu cầu hiện vật (DonationNeed).
   */
  async createEvent(actor: AuthenticatedUser, dto: CreateEventDto) {
    // 1. Phân quyền: Người tạo phải là ORGANIZER của Organization tương ứng
    await this.organizationAccessService.requireOrganizer(
      actor.id,
      dto.organizationId,
    );

    // 2. Validate thời gian: startDate < endDate nếu có endDate
    const start = new Date(dto.startDate);
    let end: Date | null = null;
    if (dto.endDate) {
      end = new Date(dto.endDate);
      if (start >= end) {
        throw new BadRequestException('startDate must be before endDate');
      }
    }

    // 3. Validate Volunteer Roles (US-08)
    if (dto.volunteerRoles && dto.volunteerRoles.length > 0) {
      const roleNames = dto.volunteerRoles.map((r) =>
        r.name.trim().toLowerCase(),
      );
      if (new Set(roleNames).size !== roleNames.length) {
        throw new BadRequestException(
          'Volunteer role names must be unique within an event',
        );
      }
    }

    // 4. Validate Donation Needs (US-08)
    if (dto.donationNeeds && dto.donationNeeds.length > 0) {
      const needKeys = dto.donationNeeds.map(
        (n) => `${n.itemTypeId}:${n.unitId}`,
      );
      if (new Set(needKeys).size !== needKeys.length) {
        throw new BadRequestException(
          'Donation need itemType and unit combination must be unique',
        );
      }

      const itemTypeIds = dto.donationNeeds.map((n) => n.itemTypeId);
      const unitIds = dto.donationNeeds.map((n) => n.unitId);

      const [validItems, validUnits] = await Promise.all([
        this.repository.validateItemTypes(itemTypeIds),
        this.repository.validateUnits(unitIds),
      ]);

      if (validItems.length !== new Set(itemTypeIds).size) {
        throw new BadRequestException(
          'One or more item types are invalid or inactive',
        );
      }
      if (validUnits.length !== new Set(unitIds).size) {
        throw new BadRequestException(
          'One or more units are invalid or inactive',
        );
      }
    }

    // 5. Tạo Event ở trạng thái DRAFT hoặc PENDING_APPROVAL (chờ Admin duyệt) cùng roles và needs trong 1 transaction
    const initialStatus = dto.submitForApproval
      ? EventStatus.PENDING_APPROVAL
      : EventStatus.DRAFT;

    if (initialStatus === EventStatus.PENDING_APPROVAL) {
      await this.organizationAccessService.requireApprovedOrganizer(
        actor.id,
        dto.organizationId,
      );
    }

    return this.prisma.$transaction(async (tx) => {
      const created = await this.repository.create(
        {
          organization: { connect: { id: dto.organizationId } },
          createdBy: { connect: { id: actor.id } },
          title: dto.title.trim(),
          description: dto.description?.trim(),
          location: dto.location.trim(),
          contactName: dto.contactName.trim(),
          contactPhone: dto.contactPhone?.trim(),
          startDate: start,
          endDate: end,
          status: initialStatus,
          category: dto.category?.trim(),
          imageUrl: dto.imageUrl?.trim() || null,
          volunteerRoles:
            dto.volunteerRoles && dto.volunteerRoles.length > 0
              ? {
                  create: dto.volunteerRoles.map((vr) => ({
                    name: vr.name.trim(),
                    quantity: vr.quantity,
                    description: vr.description?.trim(),
                  })),
                }
              : undefined,
          donationNeeds:
            dto.donationNeeds && dto.donationNeeds.length > 0
              ? {
                  create: dto.donationNeeds.map((dn) => ({
                    itemType: { connect: { id: dn.itemTypeId } },
                    unit: { connect: { id: dn.unitId } },
                    targetQuantity: new Prisma.Decimal(dn.targetQuantity),
                    notes: dn.notes?.trim(),
                  })),
                }
              : undefined,
        } as Prisma.EventCreateInput,
        tx,
      );

      if (initialStatus === EventStatus.PENDING_APPROVAL) {
        await this.transparencyRepo.append(tx, {
          eventId: created.id,
          action: 'EVENT_SUBMITTED_FOR_APPROVAL',
          entityType: TransparencyEntityType.EVENT,
          entityId: created.id,
          actorId: actor.id,
          oldStatus: EventStatus.DRAFT,
          newStatus: EventStatus.PENDING_APPROVAL,
          details: {
            title: created.title,
            organizationId: dto.organizationId,
          },
          isPublic: false,
        });
      }

      return created;
    });
  }

  /**
   * US-10: Khám phá & Tìm kiếm Chiến dịch công khai (hoặc lọc theo organizationId cho Organizer)
   */
  async getAllEvents(query: EventQueryDto) {
    const where = eventTextFilters(query);

    if (query.organizationId) {
      where.organizationId = query.organizationId;
      if (query.status) {
        where.status = query.status;
      }
    } else {
      // Mặc định công khai chỉ tìm sự kiện PUBLISHED (hoặc CLOSED nếu client yêu cầu rõ)
      const publicAllowedStatuses: EventStatus[] = [
        EventStatus.PUBLISHED,
        EventStatus.CLOSED,
      ];
      where.status =
        query.status && publicAllowedStatuses.includes(query.status)
          ? query.status
          : EventStatus.PUBLISHED;
    }

    // Lọc theo thời gian bắt đầu
    if (query.from || query.to) {
      where.startDate = {};
      if (query.from) {
        where.startDate.gte = new Date(query.from);
      }
      if (query.to) {
        where.startDate.lte = new Date(query.to);
      }
    }

    // Lọc theo loại hàng hóa cần quyên góp
    if (query.itemTypeId) {
      where.donationNeeds = {
        some: { itemTypeId: query.itemTypeId },
      };
    }

    const skip = query.skip ?? 0;
    const take = query.take ?? 20;

    const events = await this.repository.findMany({
      skip,
      take,
      where,
      orderBy: { startDate: 'asc' },
    });
    return this.enrichEvents(events);
  }

  async getHomeEvents() {
    const events = await this.repository.findHomeEvents(20);
    return events
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
      .map(({ createdAt: _createdAt, ...event }) => event);
  }

  async getDiscoveryEvents(query: EventDiscoveryQueryDto) {
    const { skip = 0, take = 12 } = query;
    const where = { ...eventTextFilters(query), status: EventStatus.PUBLISHED };
    const category = query.category?.trim();
    const categoryFilter: Prisma.EventWhereInput = category === 'disaster_relief'
      ? { OR: [{ category }, { category: null }, { category: '' }] }
      : { category: category || undefined };
    const rows = await this.repository.findDiscoveryEvents(
      { ...where, AND: category ? [categoryFilter] : undefined },
      skip,
      take + 1,
    );
    if (rows.length === 0) return { items: [], nextSkip: null };

    const cards = rows.slice(0, take);
    const { required, approved, pledged } = await this.repository.getDiscoveryTotals(
      cards.map((card) => card.id),
      cards.flatMap((card) => card.donationNeeds.map((need) => need.id)),
    );
    const requiredByEvent = new Map(required.map((total) => [total.eventId, total._sum.quantity ?? 0]));
    const approvedByEvent = new Map(approved.map((total) => [total.eventId, total._count._all]));
    const pledgedByNeed = new Map(pledged.map((total) => [total.donationNeedId, Number(total._sum.quantity)]));

    return {
      items: cards.map(({ donationNeeds, ...card }) => {
        const need = donationNeeds[0];
        return {
          ...card,
          imageUrl: card.imageUrl?.trim() || null,
          neededVolunteers: Math.max(
            0,
            (requiredByEvent.get(card.id) ?? 0) - (approvedByEvent.get(card.id) ?? 0),
          ),
          primaryNeed: need ? {
            itemType: need.itemType.name,
            targetQuantity: Number(need.targetQuantity),
            pledgedQuantity: pledgedByNeed.get(need.id) ?? 0,
          } : null,
        };
      }),
      nextSkip: rows.length > take ? skip + take : null,
    };
  }

  /**
   * US-10: Xem chi tiết Chiến dịch
   */
  async getEventById(id: string) {
    const event = await this.repository.findById(id);
    if (!event) {
      throw new NotFoundException('Event not found');
    }
    const [enriched] = await this.enrichEvents([event]);
    return enriched;
  }

  private async enrichEvents<T extends Record<string, any>>(
    events: T[],
  ): Promise<T[]> {
    if (
      events.length === 0 ||
      typeof this.prisma?.volunteerApplication?.findMany !== 'function' ||
      typeof this.prisma?.donation?.findMany !== 'function' ||
      typeof this.prisma?.inventory?.findMany !== 'function'
    ) {
      return events;
    }

    const eventIds = events.map((e) => e.id).filter(Boolean);
    if (eventIds.length === 0) return events;

    const [approvedApps, donations, inventories] = await Promise.all([
      this.prisma.volunteerApplication.findMany({
        where: { eventId: { in: eventIds }, status: 'APPROVED' },
        select: { eventId: true, volunteerRoleId: true },
      }),
      this.prisma.donation.findMany({
        where: {
          eventId: { in: eventIds },
          status: { notIn: ['CANCELLED', 'REJECTED'] },
        },
        select: {
          eventId: true,
          donationNeedId: true,
          quantity: true,
          receivedQuantity: true,
        },
      }),
      this.prisma.inventory.findMany({
        where: { eventId: { in: eventIds } },
        select: {
          eventId: true,
          itemTypeId: true,
          unitId: true,
          receivedQuantity: true,
          distributedQuantity: true,
        },
      }),
    ]);

    const approvedByRole = new Map<string, number>();
    for (const app of approvedApps) {
      approvedByRole.set(
        app.volunteerRoleId,
        (approvedByRole.get(app.volunteerRoleId) ?? 0) + 1,
      );
    }

    const pledgedByNeed = new Map<string, number>();
    const receivedByNeed = new Map<string, number>();
    for (const don of donations) {
      const qty =
        typeof don.quantity === 'object' && don.quantity?.toNumber
          ? don.quantity.toNumber()
          : Number(don.quantity ?? 0);
      const rec =
        typeof don.receivedQuantity === 'object' &&
        don.receivedQuantity?.toNumber
          ? don.receivedQuantity.toNumber()
          : Number(don.receivedQuantity ?? 0);
      pledgedByNeed.set(
        don.donationNeedId,
        (pledgedByNeed.get(don.donationNeedId) ?? 0) + qty,
      );
      receivedByNeed.set(
        don.donationNeedId,
        (receivedByNeed.get(don.donationNeedId) ?? 0) + rec,
      );
    }

    const inventoryByKey = new Map<
      string,
      { received: number; distributed: number }
    >();
    for (const inv of inventories) {
      const rec =
        typeof inv.receivedQuantity === 'object' && inv.receivedQuantity?.toNumber
          ? inv.receivedQuantity.toNumber()
          : Number(inv.receivedQuantity ?? 0);
      const dist =
        typeof inv.distributedQuantity === 'object' &&
        inv.distributedQuantity?.toNumber
          ? inv.distributedQuantity.toNumber()
          : Number(inv.distributedQuantity ?? 0);
      inventoryByKey.set(`${inv.eventId}:${inv.itemTypeId}:${inv.unitId}`, {
        received: rec,
        distributed: dist,
      });
    }

    return events.map((ev) => ({
      ...ev,
      volunteerRoles: Array.isArray(ev.volunteerRoles)
        ? ev.volunteerRoles.map((r: any) => ({
            ...r,
            approvedQuantity: approvedByRole.get(r.id) ?? 0,
          }))
        : ev.volunteerRoles,
      donationNeeds: Array.isArray(ev.donationNeeds)
        ? ev.donationNeeds.map((n: any) => {
            const inv = inventoryByKey.get(
              `${ev.id}:${n.itemTypeId}:${n.unitId}`,
            );
            return {
              ...n,
              pledgedQuantity: pledgedByNeed.get(n.id) ?? 0,
              receivedQuantity:
                inv?.received ?? receivedByNeed.get(n.id) ?? 0,
              distributedQuantity: inv?.distributed ?? 0,
            };
          })
        : ev.donationNeeds,
    }));
  }

  /**
   * Cập nhật thông tin Chiến dịch và cấu hình Roles/Needs
   */
  async updateEvent(actor: AuthenticatedUser, id: string, dto: UpdateEventDto) {
    const event = await this.repository.findById(id);
    if (!event) {
      throw new NotFoundException('Event not found');
    }

    // Quyền: phải là ORGANIZER của tổ chức sở hữu Event
    await this.organizationAccessService.requireOrganizer(
      actor.id,
      event.organizationId,
    );

    if (
      event.status === EventStatus.CLOSED ||
      event.status === EventStatus.CANCELLED
    ) {
      throw new BadRequestException(
        'Cannot update a closed or cancelled event',
      );
    }

    // Validate thời gian
    const start = dto.startDate ? new Date(dto.startDate) : event.startDate;
    const end =
      dto.endDate !== undefined
        ? dto.endDate
          ? new Date(dto.endDate)
          : null
        : event.endDate;
    if (end && start >= end) {
      throw new BadRequestException('startDate must be before endDate');
    }

    // Validate Volunteer Roles nếu có cập nhật
    if (dto.volunteerRoles) {
      const roleNames = dto.volunteerRoles.map((r) =>
        r.name.trim().toLowerCase(),
      );
      if (new Set(roleNames).size !== roleNames.length) {
        throw new BadRequestException(
          'Volunteer role names must be unique within an event',
        );
      }
    }

    // Validate Donation Needs nếu có cập nhật
    if (dto.donationNeeds) {
      const needKeys = dto.donationNeeds.map(
        (n) => `${n.itemTypeId}:${n.unitId}`,
      );
      if (new Set(needKeys).size !== needKeys.length) {
        throw new BadRequestException(
          'Donation need itemType and unit combination must be unique',
        );
      }

      const itemTypeIds = dto.donationNeeds.map((n) => n.itemTypeId);
      const unitIds = dto.donationNeeds.map((n) => n.unitId);

      const [validItems, validUnits] = await Promise.all([
        this.repository.validateItemTypes(itemTypeIds),
        this.repository.validateUnits(unitIds),
      ]);

      if (validItems.length !== new Set(itemTypeIds).size) {
        throw new BadRequestException(
          'One or more item types are invalid or inactive',
        );
      }
      if (validUnits.length !== new Set(unitIds).size) {
        throw new BadRequestException(
          'One or more units are invalid or inactive',
        );
      }
    }

    return this.prisma.$transaction(async (tx) => {
      // Nếu có cập nhật volunteerRoles
      if (dto.volunteerRoles) {
        if (event.status !== EventStatus.DRAFT) {
          const appCount = await tx.volunteerApplication.count({
            where: { eventId: id },
          });
          if (appCount > 0) {
            throw new BadRequestException(
              'Cannot reconfigure volunteer roles after applications have been submitted',
            );
          }
        }
        await this.repository.deleteVolunteerRoles(id, tx);
        for (const vr of dto.volunteerRoles) {
          await tx.volunteerRole.create({
            data: {
              eventId: id,
              name: vr.name.trim(),
              quantity: vr.quantity,
              description: vr.description?.trim(),
            },
          });
        }
      }

      // Nếu có cập nhật donationNeeds
      if (dto.donationNeeds) {
        if (event.status !== EventStatus.DRAFT) {
          const donCount = await tx.donation.count({
            where: { eventId: id },
          });
          if (donCount > 0) {
            throw new BadRequestException(
              'Cannot reconfigure donation needs after donations have been pledged',
            );
          }
        }
        await this.repository.deleteDonationNeeds(id, tx);
        for (const dn of dto.donationNeeds) {
          await tx.donationNeed.create({
            data: {
              eventId: id,
              itemTypeId: dn.itemTypeId,
              unitId: dn.unitId,
              targetQuantity: new Prisma.Decimal(dn.targetQuantity),
              notes: dn.notes?.trim(),
            },
          });
        }
      }

      // Cập nhật thông tin cơ bản của Event
      await this.repository.update(
        id,
        {
          title: dto.title?.trim(),
          description:
            dto.description !== undefined ? dto.description?.trim() : undefined,
          location: dto.location?.trim(),
          contactName: dto.contactName?.trim(),
          contactPhone:
            dto.contactPhone !== undefined
              ? dto.contactPhone?.trim()
              : undefined,
          startDate: dto.startDate ? new Date(dto.startDate) : undefined,
          endDate: end,
          category: dto.category !== undefined ? dto.category?.trim() : undefined,
          imageUrl:
            dto.imageUrl !== undefined
              ? dto.imageUrl?.trim() || null
              : undefined,
        } as Prisma.EventUpdateInput,
        tx,
      );

      return this.repository.findById(id, tx);
    });
  }

  /**
   * US-09: Công bố Chiến dịch (Publish Event) & Thay đổi trạng thái vòng đời
   */
  async changeStatus(
    actor: AuthenticatedUser,
    id: string,
    dto: ChangeEventStatusDto,
  ) {
    const event = await this.repository.findById(id);
    if (!event) {
      throw new NotFoundException('Event not found');
    }

    if (event.status === dto.status) {
      throw new BadRequestException(`Event is already in status ${dto.status}`);
    }

    // 1. Kiểm tra tính hợp lệ của việc chuyển trạng thái (State Transition)
    if (
      event.status === EventStatus.CLOSED ||
      event.status === EventStatus.CANCELLED
    ) {
      // Platform Admin được phép kiểm duyệt / mở lại (reopen) sự kiện CLOSED -> PUBLISHED
      if (
        actor.systemRole !== SystemRole.ADMIN ||
        event.status === EventStatus.CANCELLED
      ) {
        throw new BadRequestException(
          'Cannot change status of a closed or cancelled event',
        );
      }
    }

    if (event.status === EventStatus.DRAFT || event.status === EventStatus.REJECTED) {
      if (
        dto.status !== EventStatus.PENDING_APPROVAL &&
        dto.status !== EventStatus.PUBLISHED &&
        dto.status !== EventStatus.CANCELLED
      ) {
        throw new BadRequestException(
          'A draft or rejected event can only transition to PENDING_APPROVAL, PUBLISHED (admin), or CANCELLED',
        );
      }
    } else if (event.status === EventStatus.PENDING_APPROVAL) {
      if (
        dto.status !== EventStatus.PUBLISHED &&
        dto.status !== EventStatus.REJECTED &&
        dto.status !== EventStatus.DRAFT &&
        dto.status !== EventStatus.CANCELLED
      ) {
        throw new BadRequestException(
          'A pending event can only transition to PUBLISHED, REJECTED, DRAFT, or CANCELLED',
        );
      }
    } else if (event.status === EventStatus.PUBLISHED) {
      if (
        dto.status !== EventStatus.CLOSED &&
        dto.status !== EventStatus.CANCELLED
      ) {
        throw new BadRequestException(
          'A published event can only transition to CLOSED or CANCELLED',
        );
      }
    }

    // 2. Phân quyền:
    // - Platform Admin có quyền phê duyệt / từ chối / kiểm duyệt các chiến dịch
    // - Organizer KHÔNG ĐƯỢC tự chuyển chiến dịch sang PUBLISHED hoặc REJECTED
    if (actor.systemRole === SystemRole.ADMIN) {
      if (dto.status === EventStatus.PUBLISHED) {
        const org = await this.prisma.organization.findUnique({
          where: { id: event.organizationId },
        });
        if (!org || org.status !== OrgStatus.APPROVED) {
          throw new ForbiddenException(
            'The organization must be approved before publishing events',
          );
        }
      }
    } else {
      if (dto.status === EventStatus.PUBLISHED) {
        throw new ForbiddenException(
          'Chiến dịch cần được Quản trị viên (Admin) phê duyệt trước khi công khai',
        );
      }
      if (dto.status === EventStatus.REJECTED) {
        throw new ForbiddenException(
          'Chỉ Quản trị viên (Admin) mới có quyền từ chối chiến dịch',
        );
      }
      if (dto.status === EventStatus.PENDING_APPROVAL) {
        await this.organizationAccessService.requireApprovedOrganizer(
          actor.id,
          event.organizationId,
        );
      } else {
        await this.organizationAccessService.requireOrganizer(
          actor.id,
          event.organizationId,
        );
      }
    }

    // 3. Cập nhật trạng thái và ghi nhận Transparency Audit Log trong cùng 1 transaction
    const updatePayload: Prisma.EventUpdateInput = { status: dto.status };
    if (dto.status === EventStatus.PENDING_APPROVAL) {
      updatePayload.rejectionReason = null;
      updatePayload.reviewedAt = null;
      updatePayload.reviewedBy = { disconnect: true };
    } else if (
      actor.systemRole === SystemRole.ADMIN &&
      (dto.status === EventStatus.PUBLISHED || dto.status === EventStatus.REJECTED)
    ) {
      updatePayload.reviewedAt = new Date();
      updatePayload.reviewedBy = { connect: { id: actor.id } };
      if (dto.status === EventStatus.PUBLISHED) {
        updatePayload.rejectionReason = null;
      }
    }

    return this.prisma.$transaction(async (tx) => {
      const updatedEvent = await this.repository.update(
        id,
        updatePayload,
        tx,
      );

      await this.transparencyRepo.append(tx, {
        eventId: event.id,
        action: 'EVENT_STATUS_CHANGED',
        entityType: TransparencyEntityType.EVENT,
        entityId: event.id,
        actorId: actor.id,
        oldStatus: event.status,
        newStatus: dto.status,
        details: {
          previousStatus: event.status,
          newStatus: dto.status,
        },
        isPublic:
          dto.status === EventStatus.PUBLISHED ||
          event.status === EventStatus.PUBLISHED,
      });

      return updatedEvent;
    });
  }

  /**
   * Xóa Chiến dịch DRAFT (chỉ cho phép xóa khi còn là nháp)
   */
  async deleteDraft(actor: AuthenticatedUser, id: string) {
    const event = await this.repository.findById(id);
    if (!event) {
      throw new NotFoundException('Event not found');
    }

    await this.organizationAccessService.requireOrganizer(
      actor.id,
      event.organizationId,
    );

    if (
      event.status !== EventStatus.DRAFT &&
      event.status !== EventStatus.REJECTED
    ) {
      throw new BadRequestException(
        'Only DRAFT or REJECTED events may be deleted',
      );
    }

    const [appCount, donCount, batchCount, tripCount] = await Promise.all([
      this.prisma.volunteerApplication.count({ where: { eventId: id } }),
      this.prisma.donation.count({ where: { eventId: id } }),
      this.prisma.batch.count({ where: { eventId: id } }),
      this.prisma.trip.count({ where: { eventId: id } }),
    ]);

    if (appCount > 0 || donCount > 0 || batchCount > 0 || tripCount > 0) {
      throw new BadRequestException(
        'Cannot delete event with existing applications, donations, batches or trips',
      );
    }

    return this.prisma.$transaction(async (tx) => {
      await this.repository.deleteVolunteerRoles(id, tx);
      await this.repository.deleteDonationNeeds(id, tx);
      await this.repository.delete(id, tx);
      return { id, message: 'Event draft deleted successfully' };
    });
  }

  /**
   * KAN-17 / FR06: Lấy danh mục ItemTypes active
   */
  async getActiveItemTypes() {
    return this.repository.findActiveItemTypes();
  }

  /**
   * KAN-17 / FR06: Lấy danh mục Units active
   */
  async getActiveUnits() {
    return this.repository.findActiveUnits();
  }

  /**
   * Lấy danh mục khu vực (AREAS) từ các sự kiện hiện có
   */
  async getActiveAreas() {
    const events = await this.prisma.event.findMany({
      where: { status: { not: EventStatus.DRAFT } },
      select: { location: true },
    });
    const areas = Array.from(
      new Set(events.map((e) => e.location).filter(Boolean))
    ).sort();
    return areas;
  }

  /**
   * KAN-17: Lấy danh sách Donation Needs theo Event ID
   */
  async getDonationNeeds(eventId: string) {
    const event = await this.repository.findById(eventId);
    if (!event) {
      throw new NotFoundException('Event not found');
    }
    const needs = await this.repository.findDonationNeedsByEventId(eventId);
    const [enriched] = await this.enrichEvents([
      { id: eventId, donationNeeds: needs },
    ]);
    return enriched.donationNeeds;
  }

  /**
   * KAN-17: Bổ sung Donation Need vào Event DRAFT
   */
  async addDonationNeed(
    actor: AuthenticatedUser,
    eventId: string,
    dto: DonationNeedInputDto,
  ) {
    const event = await this.repository.findById(eventId);
    if (!event) {
      throw new NotFoundException('Event not found');
    }

    await this.organizationAccessService.requireOrganizer(
      actor.id,
      event.organizationId,
    );

    if (event.status !== EventStatus.DRAFT) {
      throw new BadRequestException(
        'Can only add donation needs to a DRAFT event',
      );
    }

    const [validItems, validUnits] = await Promise.all([
      this.repository.validateItemTypes([dto.itemTypeId]),
      this.repository.validateUnits([dto.unitId]),
    ]);

    if (validItems.length === 0) {
      throw new BadRequestException('Item type is invalid or inactive');
    }
    if (validUnits.length === 0) {
      throw new BadRequestException('Unit is invalid or inactive');
    }

    const existingNeeds =
      await this.repository.findDonationNeedsByEventId(eventId);
    const isDuplicate = existingNeeds.some(
      (n) => n.itemTypeId === dto.itemTypeId && n.unitId === dto.unitId,
    );
    if (isDuplicate) {
      throw new BadRequestException(
        'This item type and unit combination already exists for this event',
      );
    }

    return this.repository.createDonationNeed({
      eventId,
      itemTypeId: dto.itemTypeId,
      unitId: dto.unitId,
      targetQuantity: new Prisma.Decimal(dto.targetQuantity),
      notes: dto.notes?.trim(),
    });
  }

  /**
   * KAN-17: Xóa Donation Need khỏi Event DRAFT
   */
  async removeDonationNeed(
    actor: AuthenticatedUser,
    eventId: string,
    needId: string,
  ) {
    const event = await this.repository.findById(eventId);
    if (!event) {
      throw new NotFoundException('Event not found');
    }

    await this.organizationAccessService.requireOrganizer(
      actor.id,
      event.organizationId,
    );

    if (event.status !== EventStatus.DRAFT) {
      throw new BadRequestException(
        'Can only remove donation needs from a DRAFT event',
      );
    }

    const need = await this.repository.findDonationNeedById(needId);
    if (!need || need.eventId !== eventId) {
      throw new NotFoundException('Donation need not found for this event');
    }

    const donationCount = await this.prisma.donation.count({
      where: { donationNeedId: needId },
    });
    if (donationCount > 0) {
      throw new BadRequestException(
        'Cannot remove donation need that has existing donations',
      );
    }

    await this.repository.deleteDonationNeed(needId);
    return { id: needId, message: 'Donation need removed successfully' };
  }

  /**
   * EVT-SUB: Cập nhật độc lập 1 nhu cầu quyên góp (DonationNeed)
   */
  async updateDonationNeed(
    actor: AuthenticatedUser,
    needId: string,
    dto: UpdateDonationNeedDto,
    expectedEventId?: string,
  ) {
    const need = await this.repository.findDonationNeedById(needId);
    if (!need || (expectedEventId && need.eventId !== expectedEventId)) {
      throw new NotFoundException('Donation need not found');
    }

    if (actor.systemRole !== SystemRole.ADMIN) {
      await this.organizationAccessService.requireOrganizer(
        actor.id,
        need.event.organizationId,
      );
    }

    if (
      need.event.status === EventStatus.CLOSED ||
      need.event.status === EventStatus.CANCELLED
    ) {
      throw new BadRequestException(
        'Cannot update donation need of a closed or cancelled event',
      );
    }

    const nextItemTypeId = dto.itemTypeId ?? need.itemTypeId;
    const nextUnitId = dto.unitId ?? need.unitId;

    if (
      nextItemTypeId !== need.itemTypeId ||
      nextUnitId !== need.unitId
    ) {
      const donationCount = await this.prisma.donation.count({
        where: { donationNeedId: needId },
      });
      if (donationCount > 0) {
        throw new BadRequestException(
          'Cannot change itemType or unit of a donation need that already has donations',
        );
      }

      const [validItems, validUnits] = await Promise.all([
        this.repository.validateItemTypes([nextItemTypeId]),
        this.repository.validateUnits([nextUnitId]),
      ]);
      if (validItems.length === 0) {
        throw new BadRequestException('Item type is invalid or inactive');
      }
      if (validUnits.length === 0) {
        throw new BadRequestException('Unit is invalid or inactive');
      }

      const existingNeeds = await this.repository.findDonationNeedsByEventId(
        need.eventId,
      );
      const isDuplicate = existingNeeds.some(
        (n) =>
          n.id !== needId &&
          n.itemTypeId === nextItemTypeId &&
          n.unitId === nextUnitId,
      );
      if (isDuplicate) {
        throw new BadRequestException(
          'This item type and unit combination already exists for this event',
        );
      }
    }

    return this.repository.updateDonationNeed(needId, {
      itemTypeId: dto.itemTypeId,
      unitId: dto.unitId,
      targetQuantity:
        dto.targetQuantity !== undefined
          ? new Prisma.Decimal(dto.targetQuantity)
          : undefined,
      notes: dto.notes !== undefined ? dto.notes?.trim() : undefined,
    });
  }

  /**
   * EVT-SUB: Xóa độc lập 1 nhu cầu quyên góp theo ID (DELETE /api/events/donation-needs/:id)
   */
  async removeDonationNeedById(actor: AuthenticatedUser, needId: string) {
    const need = await this.repository.findDonationNeedById(needId);
    if (!need) {
      throw new NotFoundException('Donation need not found');
    }
    return this.removeDonationNeed(actor, need.eventId, needId);
  }

  /**
   * EVT-SUB: Lấy danh sách vị trí tình nguyện viên (VolunteerRole) theo Event ID
   */
  async getVolunteerRoles(eventId: string) {
    const event = await this.repository.findById(eventId);
    if (!event) {
      throw new NotFoundException('Event not found');
    }
    return this.repository.findVolunteerRolesByEventId(eventId);
  }

  /**
   * EVT-SUB: Thêm độc lập 1 vị trí tình nguyện viên vào Event
   */
  async addVolunteerRole(
    actor: AuthenticatedUser,
    eventId: string,
    dto: VolunteerRoleInputDto,
  ) {
    const event = await this.repository.findById(eventId);
    if (!event) {
      throw new NotFoundException('Event not found');
    }

    if (actor.systemRole !== SystemRole.ADMIN) {
      await this.organizationAccessService.requireOrganizer(
        actor.id,
        event.organizationId,
      );
    }

    if (
      event.status === EventStatus.CLOSED ||
      event.status === EventStatus.CANCELLED
    ) {
      throw new BadRequestException(
        'Cannot add volunteer roles to a closed or cancelled event',
      );
    }

    const existingRoles =
      await this.repository.findVolunteerRolesByEventId(eventId);
    const normalizedName = dto.name.trim().toLowerCase();
    if (
      existingRoles.some((r) => r.name.trim().toLowerCase() === normalizedName)
    ) {
      throw new BadRequestException(
        'Volunteer role name must be unique within an event',
      );
    }

    return this.repository.createVolunteerRole({
      eventId,
      name: dto.name.trim(),
      quantity: dto.quantity,
      description: dto.description?.trim(),
    });
  }

  /**
   * EVT-SUB: Cập nhật độc lập 1 vị trí tình nguyện viên (PATCH /api/events/volunteer-roles/:id)
   */
  async updateVolunteerRole(
    actor: AuthenticatedUser,
    roleId: string,
    dto: UpdateVolunteerRoleDto,
    expectedEventId?: string,
  ) {
    const role = await this.repository.findVolunteerRoleById(roleId);
    if (!role || (expectedEventId && role.eventId !== expectedEventId)) {
      throw new NotFoundException('Volunteer role not found');
    }

    if (actor.systemRole !== SystemRole.ADMIN) {
      await this.organizationAccessService.requireOrganizer(
        actor.id,
        role.event.organizationId,
      );
    }

    if (
      role.event.status === EventStatus.CLOSED ||
      role.event.status === EventStatus.CANCELLED
    ) {
      throw new BadRequestException(
        'Cannot update volunteer role of a closed or cancelled event',
      );
    }

    if (dto.name !== undefined) {
      const existingRoles = await this.repository.findVolunteerRolesByEventId(
        role.eventId,
      );
      const normalizedName = dto.name.trim().toLowerCase();
      if (
        existingRoles.some(
          (r) =>
            r.id !== roleId && r.name.trim().toLowerCase() === normalizedName,
        )
      ) {
        throw new BadRequestException(
          'Volunteer role name must be unique within an event',
        );
      }
    }

    return this.repository.updateVolunteerRole(roleId, {
      name: dto.name !== undefined ? dto.name.trim() : undefined,
      quantity: dto.quantity,
      description:
        dto.description !== undefined ? dto.description?.trim() : undefined,
    });
  }

  /**
   * EVT-SUB: Xóa độc lập 1 vị trí tình nguyện viên (DELETE /api/events/volunteer-roles/:id)
   */
  async removeVolunteerRole(
    actor: AuthenticatedUser,
    roleId: string,
    expectedEventId?: string,
  ) {
    const role = await this.repository.findVolunteerRoleById(roleId);
    if (!role || (expectedEventId && role.eventId !== expectedEventId)) {
      throw new NotFoundException('Volunteer role not found');
    }

    if (actor.systemRole !== SystemRole.ADMIN) {
      await this.organizationAccessService.requireOrganizer(
        actor.id,
        role.event.organizationId,
      );
    }

    const appCount = await this.prisma.volunteerApplication.count({
      where: { volunteerRoleId: roleId },
    });
    if (appCount > 0) {
      throw new BadRequestException(
        'Cannot remove volunteer role that already has volunteer applications',
      );
    }

    await this.repository.deleteVolunteerRole(roleId);
    return { id: roleId, message: 'Volunteer role removed successfully' };
  }
}
