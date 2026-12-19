import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { Prisma, SystemRole } from '@prisma/client';
import type { PaginationDto } from '../../common/dto/pagination.dto.js';
import type { AuthenticatedUser } from '../../common/types/authenticated-user.js';
import { PrismaService } from '../../database/prisma.service.js';
import { OrganizationAccessService } from '../organizations/organization-access.service.js';
import { readOrganizerSummary } from './organizer-summary.query.js';
import { recruitmentSelect, recruitmentTotals } from '../events/recruitment.js';
import { readEventProgress } from '../events/event-progress.query.js';
import { readOrganizerTrip } from './organizer-trip.query.js';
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

export type OrganizerTripDetails = Prisma.TripGetPayload<{
  include: typeof tripDetailsInclude;
}>;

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
    const event = await this.prisma.event.findFirst({
      where: this.eventScope(actor, eventId),
      select: {
        volunteerRoles: {
          orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
          select: { id: true, name: true, description: true, quantity: true },
        },
        donationNeeds: {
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
        },
      },
    });
    if (!event) return { id: eventId, volunteerRoles: [], donationNeeds: [] };
    const progress = await readEventProgress(this.prisma, [eventId]);
    return {
      id: eventId,
      volunteerRoles: event.volunteerRoles.map(progress.role),
      donationNeeds: event.donationNeeds.map(progress.need),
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
              volunteerRoles: { select: recruitmentSelect },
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
      return {
        ...page,
        counts,
        items: page.items.map(({ volunteerRoles, ...event }) => ({
          ...event,
          ...recruitmentTotals(volunteerRoles),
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

  async tripDetails(
    actor: AuthenticatedUser,
    organizationId: string,
    tripId: string,
  ) {
    const startedAt = performance.now();
    try {
      return await readOrganizerTrip(
        this.prisma,
        actor,
        organizationId,
        tripId,
      );
    } finally {
      this.logger.log(
        `trip-details queryMs=${Math.round(performance.now() - startedAt)}`,
      );
    }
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
    return this.read(actor, organizationId, 'summary', () =>
      readOrganizerSummary(this.prisma, organizationId),
    );
  }
}
