import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { SystemRole } from '@prisma/client';
import type { AuthenticatedUser } from '../../common/types/authenticated-user.js';
import type { PrismaService } from '../../database/prisma.service.js';
import type { OrganizationAccessService } from '../organizations/organization-access.service.js';
import { OrganizerService } from './organizer.service.js';

const actor: AuthenticatedUser = {
  id: 'organizer',
  email: 'organizer@example.test',
  fullName: 'Organizer',
  systemRole: SystemRole.USER,
};

describe('Organizer reads', () => {
  it('checks Organizer membership before running one parameterized summary query', async () => {
    const readyBatch = {
      id: 'batch-1',
      batchCode: 'BATCH-1',
      quantity: '12.340',
      status: 'READY',
      itemType: { name: 'Rice' },
      unit: { name: 'kg' },
      event: {
        id: 'event-1',
        title: 'Campaign',
        status: 'PUBLISHED',
        organizationId: 'own-org',
      },
    };
    const summary = {
      eventsCount: 1,
      publishedEventsCount: 1,
      donationsCount: 0,
      pendingDonationsCount: 0,
      batchesCount: 1,
      readyBatchesCount: 1,
      tripsCount: 0,
      tripsInTransitCount: 0,
      pendingApplicationsCount: 0,
      pendingEvidencesCount: 0,
      readyBatches: [readyBatch],
      activeTrips: [],
    };
    const query = vi.fn().mockResolvedValue([summary]);
    const requireOrganizer = vi.fn().mockResolvedValue(undefined);
    const service = new OrganizerService(
      { $queryRaw: query } as unknown as PrismaService,
      { requireOrganizer } as unknown as OrganizationAccessService,
    );

    const result = await service.summary(actor, 'own-org');
    expect(requireOrganizer).toHaveBeenCalledWith(actor.id, 'own-org');
    expect(query).toHaveBeenCalledTimes(1);
    expect(query).toHaveBeenCalledWith(expect.any(Array), 'own-org');
    expect(requireOrganizer.mock.invocationCallOrder[0]).toBeLessThan(
      query.mock.invocationCallOrder[0],
    );
    expect(JSON.parse(JSON.stringify(result))).toEqual({
      ...summary,
      readyBatches: [{ ...readyBatch, quantity: '12.34' }],
    });
  });

  it('denies the summary before any data query when the caller is not the organization’s Organizer', async () => {
    const query = vi.fn();
    const requireOrganizer = vi
      .fn()
      .mockRejectedValue(new ForbiddenException());
    const service = new OrganizerService(
      { $queryRaw: query } as unknown as PrismaService,
      { requireOrganizer } as unknown as OrganizationAccessService,
    );

    await expect(service.summary(actor, 'other-org')).rejects.toThrow(
      ForbiddenException,
    );
    expect(requireOrganizer).toHaveBeenCalledWith(actor.id, 'other-org');
    expect(query).not.toHaveBeenCalled();
  });

  it('scopes the campaign header and its totals to the caller’s organizer membership', async () => {
    const findFirst = vi.fn().mockResolvedValue({
      id: 'campaign',
      _count: { donations: 25, donationNeeds: 2 },
    });
    const groupBy = vi
      .fn()
      .mockResolvedValue([{ status: 'APPROVED', _count: { _all: 29 } }]);
    const aggregate = vi.fn().mockResolvedValue({ _sum: { quantity: 35 } });
    const service = new OrganizerService(
      {
        event: { findFirst },
        volunteerApplication: { groupBy },
        volunteerRole: { aggregate },
      } as unknown as PrismaService,
      {} as OrganizationAccessService,
    );

    await expect(
      service.eventWorkspace(actor, 'campaign'),
    ).resolves.toMatchObject({
      donationCount: 25,
      needCount: 2,
      totalRequiredVolunteers: 35,
      volunteerCounts: { APPROVED: 29 },
    });
    const scope = {
      id: 'campaign',
      organization: {
        members: { some: { userId: actor.id, role: 'ORGANIZER' } },
      },
    };
    expect(findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: scope }),
    );
    expect(groupBy).toHaveBeenCalledWith(
      expect.objectContaining({ where: { eventId: 'campaign', event: scope } }),
    );
  });

  it('loads one scoped trip and its relations in a single database call', async () => {
    const trip = {
      id: 'trip',
      departureDate: '2026-12-17T00:00:00+00:00',
      completedAt: null,
      batches: [{ batch: { quantity: '264.000', lostQuantity: '0.125' } }],
      points: [
        { position: 1, records: [{ distributedQuantity: '2.050' }] },
        { position: 2, records: [], evidence: [] },
      ],
      volunteers: [],
    };
    const query = vi.fn().mockResolvedValue([{ trip: JSON.stringify(trip) }]);
    const service = new OrganizerService(
      { $queryRaw: query } as unknown as PrismaService,
      {} as OrganizationAccessService,
    );

    const detail = await service.tripDetails(actor, 'own-org', 'trip');
    expect(query).toHaveBeenCalledTimes(1);
    expect(query).toHaveBeenCalledWith(
      expect.any(Array),
      'own-org',
      false,
      'own-org',
      actor.id,
      'trip',
    );
    expect(detail.departureDate.toISOString()).toBe('2026-12-17T00:00:00.000Z');
    expect(detail.completedAt).toBeNull();
    expect(detail.batches[0].batch.quantity.toString()).toBe('264');
    expect(detail.batches[0].batch.lostQuantity.toNumber()).toBe(0.125);
    expect(detail.points[0].records[0].distributedQuantity.toString()).toBe(
      '2.05',
    );
    expect(detail.points[1].records).toEqual([]);
  });

  it('distinguishes denied trip access from a missing trip within the requested organization', async () => {
    const query = vi
      .fn()
      .mockResolvedValueOnce([])
      .mockResolvedValue([{ trip: null }]);
    const service = new OrganizerService(
      { $queryRaw: query } as unknown as PrismaService,
      {} as OrganizationAccessService,
    );
    await expect(
      service.tripDetails(actor, 'other-org', 'trip'),
    ).rejects.toThrow(ForbiddenException);
    await expect(
      service.tripDetails(actor, 'own-org', 'foreign-trip'),
    ).rejects.toThrow(NotFoundException);
    const admin = { ...actor, systemRole: SystemRole.ADMIN };
    await expect(
      service.tripDetails(admin, 'own-org', 'foreign-trip'),
    ).rejects.toThrow(NotFoundException);
    expect(query).toHaveBeenLastCalledWith(
      expect.any(Array),
      'own-org',
      true,
      'own-org',
      admin.id,
      'foreign-trip',
    );
  });

  it('projects trip cards without fetching batches, distribution records or evidence', async () => {
    const findMany = vi.fn().mockResolvedValue([]);
    const requireOrganizer = vi.fn().mockResolvedValue(undefined);
    const service = new OrganizerService(
      { trip: { findMany } } as unknown as PrismaService,
      { requireOrganizer } as unknown as OrganizationAccessService,
    );
    await service.tripCards(actor, 'own-org', { skip: 0, take: 20 });
    const [{ select, where }] = findMany.mock.calls[0];
    expect(where.event).toEqual({ organizationId: 'own-org' });
    expect(select._count.select).toEqual({
      volunteers: true,
      points: true,
      batches: true,
    });
    expect(select).not.toHaveProperty('batches');
    expect(select.points).toEqual({
      where: { status: 'DISTRIBUTED' },
      take: 1,
      select: { id: true },
    });
  });
  it('checks the organization membership before requesting campaign data', async () => {
    const findMany = vi.fn();
    const requireOrganizer = vi
      .fn()
      .mockRejectedValue(new ForbiddenException());
    const service = new OrganizerService(
      { event: { findMany } } as unknown as PrismaService,
      { requireOrganizer } as unknown as OrganizationAccessService,
    );

    await expect(service.eventOptions(actor, 'another-org')).rejects.toThrow(
      ForbiddenException,
    );
    expect(requireOrganizer).toHaveBeenCalledWith(actor.id, 'another-org');
    expect(findMany).not.toHaveBeenCalled();
  });

  it('applies organization and campaign scope in one paginated trip query', async () => {
    const findMany = vi
      .fn()
      .mockResolvedValue([{ id: 'first' }, { id: 'next' }]);
    const requireOrganizer = vi.fn().mockResolvedValue(undefined);
    const service = new OrganizerService(
      { trip: { findMany } } as unknown as PrismaService,
      { requireOrganizer } as unknown as OrganizationAccessService,
    );

    await expect(
      service.trips(actor, 'own-org', {
        eventId: 'campaign',
        skip: 0,
        take: 1,
      }),
    ).resolves.toEqual({ items: [{ id: 'first' }], nextSkip: 1 });
    expect(requireOrganizer).toHaveBeenCalledWith(actor.id, 'own-org');
    expect(findMany).toHaveBeenCalledTimes(1);
    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        skip: 0,
        take: 2,
        where: { eventId: 'campaign', event: { organizationId: 'own-org' } },
      }),
    );
  });

  it('counts evidence statuses for all pages without looking up trips individually', async () => {
    const findMany = vi.fn().mockResolvedValue([]);
    const groupBy = vi
      .fn()
      .mockResolvedValue([{ reviewStatus: 'PENDING', _count: { _all: 3 } }]);
    const requireOrganizer = vi.fn().mockResolvedValue(undefined);
    const service = new OrganizerService(
      { evidence: { findMany, groupBy } } as unknown as PrismaService,
      { requireOrganizer } as unknown as OrganizationAccessService,
    );

    await expect(
      service.evidence(actor, 'own-org', {
        eventId: 'campaign',
        status: 'APPROVED',
        skip: 0,
        take: 20,
      }),
    ).resolves.toEqual({ items: [], nextSkip: null, counts: { PENDING: 3 } });
    const trip = { eventId: 'campaign', event: { organizationId: 'own-org' } };
    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { trip, reviewStatus: 'APPROVED' } }),
    );
    expect(groupBy).toHaveBeenCalledWith(
      expect.objectContaining({ where: { trip } }),
    );
  });
});
