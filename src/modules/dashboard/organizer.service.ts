import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { Prisma, SystemRole } from '@prisma/client';
import type { PaginationDto } from '../../common/dto/pagination.dto.js';
import type { AuthenticatedUser } from '../../common/types/authenticated-user.js';
import { PrismaService } from '../../database/prisma.service.js';
import { OrganizationAccessService } from '../organizations/organization-access.service.js';
import type {
  OrganizerCampaignQuery,
  OrganizerDonationQuery,
  OrganizerEvidenceQuery,
  OrganizerListQuery,
  OrganizerVolunteerQuery,
} from './organizer.dto.js';

const eventOption = {
  id: true,
  title: true,
  status: true,
  organizationId: true,
} satisfies Prisma.EventSelect;

const eventTitle = { select: eventOption };
const catalogName = { select: { name: true } };
const person = {
  select: { id: true, fullName: true, email: true, phoneNumber: true },
};

const batchLabels = { itemType: catalogName, unit: catalogName };
const tripDetailsInclude = {
  event: eventTitle,
  batches: { include: { batch: { include: batchLabels } } },
  volunteers: {
    include: {
      application: {
        include: { user: person, volunteerRole: catalogName },
      },
    },
  },
  points: {
    orderBy: { position: 'asc' },
    include: {
      records: {
        include: {
          tripBatch: { include: { batch: { include: batchLabels } } },
        },
      },
      evidence: {
        where: { reviewStatus: 'APPROVED', privacyConfirmed: true },
        select: { id: true, imageUrl: true, caption: true },
      },
    },
  },
} satisfies Prisma.TripInclude;

async function readPage<T>(
  { skip, take }: PaginationDto,
  find: (page: { skip: number; take: number }) => Promise<T[]>,
) {
  const rows = await find({ skip, take: take + 1 });
  return {
    items: rows.slice(0, take),
    nextSkip: rows.length > take ? skip + take : null,
  };
}

@Injectable()
export class OrganizerService {
  private readonly logger = new Logger(OrganizerService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly access: OrganizationAccessService,
  ) {}

  private async read<T>(
    actor: AuthenticatedUser,
    organizationId: string,
    operation: string,
    query: () => Promise<T>,
  ) {
    const startedAt = performance.now();
    if (actor.systemRole !== SystemRole.ADMIN) {
      await this.access.requireOrganizer(actor.id, organizationId);
    }
    const queryStartedAt = performance.now();
    try {
      return await query();
    } finally {
      const accessMs = Math.round(queryStartedAt - startedAt);
      const queryMs = Math.round(performance.now() - queryStartedAt);
      this.logger.log(`${operation} accessMs=${accessMs} queryMs=${queryMs}`);
    }
  }

  eventOptions(actor: AuthenticatedUser, organizationId: string) {
    return this.read(actor, organizationId, 'event-options', () =>
      this.prisma.event.findMany({
        where: { organizationId },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        select: eventOption,
      }),
    );
  }

  private eventScope(
    actor: AuthenticatedUser,
    eventId: string,
  ): Prisma.EventWhereInput {
    return {
      id: eventId,
      ...(actor.systemRole === SystemRole.ADMIN
        ? {}
        : {
            organization: {
              members: { some: { userId: actor.id, role: 'ORGANIZER' } },
            },
          }),
    };
  }

  async eventWorkspace(actor: AuthenticatedUser, eventId: string) {
    const startedAt = performance.now();
    const scope = this.eventScope(actor, eventId);
    const [event, statuses, roles] = await Promise.all([
      this.prisma.event.findFirst({
        where: scope,
        select: {
          ...eventOption,
          description: true,
          location: true,
          category: true,
          startDate: true,
          endDate: true,
          contactName: true,
          contactPhone: true,
          imageUrl: true,
          rejectionReason: true,
          _count: { select: { donations: true, donationNeeds: true } },
        },
      }),
      this.prisma.volunteerApplication.groupBy({
        by: ['status'],
        where: { eventId, event: scope },
        _count: { _all: true },
      }),
      this.prisma.volunteerRole.aggregate({
        where: { eventId, event: scope },
        _sum: { quantity: true },
      }),
    ]);
    this.logger.log(
      `event-workspace queryMs=${Math.round(performance.now() - startedAt)}`,
    );
    if (!event)
      throw new NotFoundException('Campaign not found or inaccessible');
    return {
      event,
      volunteerCounts: Object.fromEntries(
        statuses.map((row) => [row.status, row._count._all]),
      ),
      totalRequiredVolunteers: roles._sum.quantity ?? 0,
      donationCount: event._count.donations,
      needCount: event._count.donationNeeds,
    };
  }

  async eventRequirements(actor: AuthenticatedUser, eventId: string) {
    const scope = { eventId, event: this.eventScope(actor, eventId) };
    const [roles, needs, approved, pledged, inventories] = await Promise.all([
      this.prisma.volunteerRole.findMany({
        where: scope,
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        select: { id: true, name: true, description: true, quantity: true },
      }),
      this.prisma.donationNeed.findMany({
        where: scope,
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        select: {
          id: true,
          itemTypeId: true,
          unitId: true,
          targetQuantity: true,
          notes: true,
          itemType: catalogName,
          unit: catalogName,
        },
      }),
      this.prisma.volunteerApplication.groupBy({
        by: ['volunteerRoleId'],
        where: { ...scope, status: 'APPROVED' },
        _count: { _all: true },
      }),
      this.prisma.donation.groupBy({
        by: ['donationNeedId'],
        where: { ...scope, status: { notIn: ['CANCELLED', 'REJECTED'] } },
        _sum: { quantity: true, receivedQuantity: true },
      }),
      this.prisma.inventory.findMany({
        where: scope,
        select: {
          itemTypeId: true,
          unitId: true,
          receivedQuantity: true,
          distributedQuantity: true,
        },
      }),
    ]);
    const approvedByRole = new Map(
      approved.map((row) => [row.volunteerRoleId, row._count._all]),
    );
    const pledgedByNeed = new Map(
      pledged.map((row) => [row.donationNeedId, row._sum]),
    );
    const inventoryByItem = new Map(
      inventories.map((row) => [`${row.itemTypeId}:${row.unitId}`, row]),
    );
    return {
      id: eventId,
      volunteerRoles: roles.map((role) => ({
        ...role,
        approvedQuantity: approvedByRole.get(role.id) ?? 0,
      })),
      donationNeeds: needs.map((need) => {
        const inventory = inventoryByItem.get(
          `${need.itemTypeId}:${need.unitId}`,
        );
        const totals = pledgedByNeed.get(need.id);
        return {
          ...need,
          pledgedQuantity: Number(totals?.quantity ?? 0),
          receivedQuantity: Number(
            inventory?.receivedQuantity ?? totals?.receivedQuantity ?? 0,
          ),
          distributedQuantity: Number(inventory?.distributedQuantity ?? 0),
        };
      }),
    };
  }

  events(
    actor: AuthenticatedUser,
    organizationId: string,
    query: OrganizerCampaignQuery,
  ) {
    return this.read(actor, organizationId, 'events', async () => {
      const [page, statusGroups] = await Promise.all([
        readPage(query, (range) =>
          this.prisma.event.findMany({
            ...range,
            where: { organizationId, status: query.status },
            orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
            select: {
              ...eventOption,
              description: true,
              location: true,
              category: true,
              startDate: true,
              endDate: true,
              rejectionReason: true,
              _count: {
                select: {
                  volunteerApplications: true,
                  donations: true,
                  trips: true,
                },
              },
            },
          }),
        ),
        this.prisma.event.groupBy({
          by: ['status'],
          where: { organizationId },
          _count: { _all: true },
        }),
      ]);
      const counts = Object.fromEntries(
        statusGroups.map((row) => [row.status, row._count._all]),
      );
      const eventIds = page.items.map((event) => event.id);
      if (eventIds.length === 0) return { ...page, counts };

      const [required, approved] = await Promise.all([
        this.prisma.volunteerRole.groupBy({
          by: ['eventId'],
          where: { eventId: { in: eventIds } },
          _sum: { quantity: true },
        }),
        this.prisma.volunteerApplication.groupBy({
          by: ['eventId'],
          where: { eventId: { in: eventIds }, status: 'APPROVED' },
          _count: { _all: true },
        }),
      ]);
      const requiredByEvent = new Map(
        required.map((row) => [row.eventId, row._sum.quantity]),
      );
      const approvedByEvent = new Map(
        approved.map((row) => [row.eventId, row._count._all]),
      );
      return {
        ...page,
        counts,
        items: page.items.map((event) => ({
          ...event,
          totalRequiredVolunteers: requiredByEvent.get(event.id) ?? 0,
          totalApprovedVolunteers: approvedByEvent.get(event.id) ?? 0,
        })),
      };
    });
  }

  volunteers(
    actor: AuthenticatedUser,
    organizationId: string,
    query: OrganizerVolunteerQuery,
  ) {
    const scope = { eventId: query.eventId, event: { organizationId } };
    return this.read(actor, organizationId, 'volunteers', () =>
      this.volunteerPage(scope, query),
    );
  }

  eventVolunteers(
    actor: AuthenticatedUser,
    eventId: string,
    query: OrganizerVolunteerQuery,
  ) {
    return this.volunteerPage(
      { eventId, event: this.eventScope(actor, eventId) },
      query,
      false,
    );
  }

  private async volunteerPage(
    scope: Prisma.VolunteerApplicationWhereInput,
    query: OrganizerVolunteerQuery,
    includeCounts = true,
  ) {
    const [page, counts] = await Promise.all([
      readPage(query, (range) =>
        this.prisma.volunteerApplication.findMany({
          ...range,
          where: { ...scope, status: query.status },
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          include: {
            event: eventTitle,
            user: person,
            volunteerRole: true,
            attendance: true,
          },
        }),
      ),
      includeCounts
        ? this.prisma.volunteerApplication.groupBy({
            by: ['status'],
            where: scope,
            _count: { _all: true },
          })
        : undefined,
    ]);
    return {
      ...page,
      counts:
        counts &&
        Object.fromEntries(counts.map((row) => [row.status, row._count._all])),
    };
  }

  donations(
    actor: AuthenticatedUser,
    organizationId: string,
    query: OrganizerDonationQuery,
  ) {
    const scope = { eventId: query.eventId, event: { organizationId } };
    return this.read(actor, organizationId, 'donations', () =>
      this.donationPage(scope, query),
    );
  }

  eventDonations(
    actor: AuthenticatedUser,
    eventId: string,
    query: OrganizerDonationQuery,
  ) {
    return this.donationPage(
      { eventId, event: this.eventScope(actor, eventId) },
      query,
      false,
    );
  }

  private async donationPage(
    scope: Prisma.DonationWhereInput,
    query: OrganizerDonationQuery,
    includeCounts = true,
  ) {
    const [page, counts] = await Promise.all([
      readPage(query, (range) =>
        this.prisma.donation.findMany({
          ...range,
          where: { ...scope, status: query.status },
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          include: {
            event: eventTitle,
            donor: person,
            itemType: catalogName,
            unit: catalogName,
            batch: { select: { id: true, batchCode: true } },
          },
        }),
      ),
      includeCounts
        ? this.prisma.donation.groupBy({
            by: ['status'],
            where: scope,
            _count: { _all: true },
          })
        : undefined,
    ]);
    return {
      ...page,
      counts:
        counts &&
        Object.fromEntries(counts.map((row) => [row.status, row._count._all])),
    };
  }

  batches(
    actor: AuthenticatedUser,
    organizationId: string,
    query: OrganizerListQuery,
  ) {
    return this.read(actor, organizationId, 'batches', () =>
      readPage(query, (range) =>
        this.prisma.batch.findMany({
          ...range,
          where: { eventId: query.eventId, event: { organizationId } },
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          include: {
            event: eventTitle,
            itemType: catalogName,
            unit: catalogName,
            _count: { select: { donations: true } },
            assignments: {
              include: { trip: { select: { id: true, tripCode: true } } },
            },
          },
        }),
      ),
    );
  }

  trips(
    actor: AuthenticatedUser,
    organizationId: string,
    query: OrganizerListQuery,
  ) {
    return this.read(actor, organizationId, 'trips', () =>
      readPage(query, (range) =>
        this.prisma.trip.findMany({
          ...range,
          where: { eventId: query.eventId, event: { organizationId } },
          orderBy: [{ departureDate: 'desc' }, { id: 'desc' }],
          include: tripDetailsInclude,
        }),
      ),
    );
  }

  tripCards(
    actor: AuthenticatedUser,
    organizationId: string,
    query: OrganizerListQuery,
  ) {
    return this.read(actor, organizationId, 'trip-cards', () =>
      readPage(query, (range) =>
        this.prisma.trip.findMany({
          ...range,
          where: { eventId: query.eventId, event: { organizationId } },
          orderBy: [{ departureDate: 'desc' }, { id: 'desc' }],
          select: {
            id: true,
            eventId: true,
            tripCode: true,
            departureDate: true,
            departurePoint: true,
            vehicle: true,
            status: true,
            volunteers: {
              where: { role: 'LEADER' },
              orderBy: { id: 'asc' },
              take: 1,
              select: {
                application: {
                  select: { user: { select: { fullName: true } } },
                },
              },
            },
            points: {
              where: { status: 'DISTRIBUTED' },
              take: 1,
              select: { id: true },
            },
            _count: {
              select: { volunteers: true, points: true, batches: true },
            },
          },
        }),
      ),
    );
  }

  tripDetails(
    actor: AuthenticatedUser,
    organizationId: string,
    tripId: string,
  ) {
    return this.read(actor, organizationId, 'trip-details', async () => {
      const trip = await this.prisma.trip.findFirst({
        where: { id: tripId, event: { organizationId } },
        include: tripDetailsInclude,
      });
      if (!trip) throw new NotFoundException('Trip not found');
      return trip;
    });
  }

  evidence(
    actor: AuthenticatedUser,
    organizationId: string,
    query: OrganizerEvidenceQuery,
  ) {
    const scope = {
      trip: { eventId: query.eventId, event: { organizationId } },
    };
    return this.read(actor, organizationId, 'evidence', async () => {
      const [page, counts] = await Promise.all([
        readPage(query, (range) =>
          this.prisma.evidence.findMany({
            ...range,
            where: { ...scope, reviewStatus: query.status },
            orderBy: [{ uploadedAt: 'desc' }, { id: 'desc' }],
            include: {
              trip: { select: { id: true, tripCode: true, eventId: true } },
              point: { select: { id: true, name: true } },
              uploadedBy: { select: { fullName: true } },
            },
          }),
        ),
        this.prisma.evidence.groupBy({
          by: ['reviewStatus'],
          where: scope,
          _count: { _all: true },
        }),
      ]);
      return {
        ...page,
        counts: Object.fromEntries(
          counts.map((row) => [row.reviewStatus, row._count._all]),
        ),
      };
    });
  }

  summary(actor: AuthenticatedUser, organizationId: string) {
    const scope = { event: { organizationId } };
    const activeStatuses: Prisma.TripWhereInput['status'] = {
      in: ['SCHEDULED', 'PREPARING', 'IN_TRANSIT'],
    };

    return this.read(actor, organizationId, 'summary', async () => {
      const [
        events,
        donations,
        batches,
        trips,
        applications,
        pendingEvidence,
        readyBatches,
        activeTrips,
      ] = await Promise.all([
        this.prisma.event.groupBy({
          by: ['status'],
          where: { organizationId },
          _count: { _all: true },
        }),
        this.prisma.donation.groupBy({
          by: ['status'],
          where: scope,
          _count: { _all: true },
        }),
        this.prisma.batch.groupBy({
          by: ['status'],
          where: scope,
          _count: { _all: true },
        }),
        this.prisma.trip.groupBy({
          by: ['status'],
          where: scope,
          _count: { _all: true },
        }),
        this.prisma.volunteerApplication.count({
          where: { ...scope, status: 'PENDING' },
        }),
        this.prisma.evidence.count({
          where: { trip: scope, reviewStatus: 'PENDING' },
        }),
        this.prisma.batch.findMany({
          where: { ...scope, status: { in: ['READY', 'ASSIGNED'] } },
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          take: 4,
          select: {
            id: true,
            batchCode: true,
            status: true,
            quantity: true,
            itemType: catalogName,
            unit: catalogName,
            event: eventTitle,
          },
        }),
        this.prisma.trip.findMany({
          where: { ...scope, status: activeStatuses },
          orderBy: [{ departureDate: 'desc' }, { id: 'desc' }],
          take: 4,
          select: {
            id: true,
            tripCode: true,
            vehicle: true,
            status: true,
            event: eventTitle,
            _count: { select: { points: true } },
          },
        }),
      ]);

      function count(
        rows: { status: string; _count: { _all: number } }[],
        status?: string,
      ) {
        return rows.reduce(
          (total, row) =>
            total + (!status || row.status === status ? row._count._all : 0),
          0,
        );
      }

      return {
        eventsCount: count(events),
        publishedEventsCount: count(events, 'PUBLISHED'),
        donationsCount: count(donations),
        pendingDonationsCount: count(donations, 'PENDING'),
        batchesCount: count(batches),
        readyBatchesCount: count(batches, 'READY'),
        tripsCount: count(trips),
        tripsInTransitCount: count(trips, 'IN_TRANSIT'),
        pendingApplicationsCount: applications,
        pendingEvidencesCount: pendingEvidence,
        readyBatches,
        activeTrips,
      };
    });
  }
}
