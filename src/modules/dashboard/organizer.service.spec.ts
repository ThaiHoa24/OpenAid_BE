import { ForbiddenException } from '@nestjs/common';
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
