import type { ConfigService } from '@nestjs/config';
import { describe, expect, it, vi } from 'vitest';
import type { PrismaService } from '../../database/prisma.service.js';
import type { OrganizationAccessService } from '../organizations/organization-access.service.js';
import type { TransparencyRepository } from '../transparency/transparency.repository.js';
import { AiService, type AiContext } from './ai.service.js';
import { asksForEvidence, plainCampaignSearch } from './chat-cards.js';

const user = { id: 'u1', fullName: 'User', email: 'user@example.test', systemRole: 'USER' as const };
const context: AiContext = {
  user, isAuthenticated: true,
  userRoles: { isAdmin: false, isOrganizer: false, organizationIds: [] },
};
const question = 'cho tôi xem ảnh minh bạch của các lần quyên góp hiện vật của tôi';
const now = new Date();

function setup() {
  const messages: unknown[] = [];
  const conversation = { id: 'c1', title: 'Test', updatedAt: now };
  const prisma = {
    donation: { findMany: vi.fn() },
    event: { findMany: vi.fn(), count: vi.fn() },
    user: { findUnique: vi.fn().mockResolvedValue({ ...user, memberships: [] }) },
    chatConversation: {
      create: vi.fn().mockResolvedValue(conversation),
      update: vi.fn().mockResolvedValue(conversation),
      findUnique: vi.fn().mockResolvedValue({ ...conversation, messages }),
      findFirst: vi.fn().mockResolvedValue({ ...conversation, messages }),
    },
    chatMessage: {
      create: vi.fn(({ data }) => {
        const row = { ...data, createdAt: now, id: String(messages.length) };
        messages.push(row);
        return row;
      }),
      update: vi.fn(({ data }) => ({ ...data, createdAt: now, role: 'ASSISTANT', id: '1' })),
    },
  };
  const service = new AiService(
    { get: vi.fn() } as unknown as ConfigService, prisma as unknown as PrismaService,
    {} as OrganizationAccessService, {} as TransparencyRepository,
  );
  return { service, prisma };
}

describe('Chat galleries', () => {
  it('distinguishes requests for photos from instructions on uploading them', () => {
    expect(asksForEvidence(question)).toBe(true);
    expect(asksForEvidence('cho minh xem hinh minh chung DON-2026-DEMO01')).toBe(true);
    expect(asksForEvidence('Hướng dẫn chụp ảnh minh chứng')).toBe(false);
    expect(asksForEvidence('Tôi muốn xem ảnh bìa chiến dịch')).toBe(false);
  });

  it('directs guests to login without querying donations or exposing the gallery', async () => {
    const { service, prisma } = setup();
    const result = await service.chatGuest(question);
    expect(result.reply).toContain('/login');
    expect(result.donationEvidence).toBeUndefined();
    expect(prisma.donation.findMany).not.toHaveBeenCalled();
  });

  it('keeps only a live query in sent, saved and regenerated replies', async () => {
    const { service, prisma } = setup();
    const result = await service.sendUserMessage(user.id, { message: question + ' trk-abc-123' });
    const request = { trackingId: 'TRK-ABC-123' };
    expect(result.assistantMessage.donationEvidence).toEqual(request);
    const saved = await service.getConversation(user.id, 'c1');
    expect(saved.messages[1].donationEvidence).toEqual(request);
    const refreshed = await service.regenerateMessage(user.id, 'c1', '1');
    expect(refreshed.assistantMessage.donationEvidence).toEqual(request);
    expect(prisma.chatMessage.update.mock.calls[0][0].data.campaigns).toEqual({ donationEvidence: request });
    expect(prisma.donation.findMany).not.toHaveBeenCalled();
  });

  it('requires the donor, a matching distribution record, approval and privacy consent, and pages by donation', async () => {
    const { service, prisma } = setup();
    const row = {
      trackingId: 'DON-1', quantity: 50, itemType: { name: 'Gạo' }, unit: { name: 'kg' }, event: { title: 'Bếp ăn' },
      batch: { batchCode: 'B1', assignments: [{
        trip: { tripCode: 'T1' }, records: [{ point: { name: 'A', evidence: [
          { id: 'p1', caption: 'Trao quà', uploadedAt: now, imageUrl: '/api/uploads/a.jpg' },
        ] } }],
      }] },
    };
    prisma.donation.findMany.mockResolvedValue([row, { ...row, trackingId: 'DON-2' }]);
    const page = await service.getDonationEvidence('u1', { skip: 0, take: 1 });
    const args = prisma.donation.findMany.mock.calls[0][0];
    const approved = { reviewStatus: 'APPROVED', privacyConfirmed: true };
    expect(args.where.donorId).toBe('u1');
    expect(args.where.batch.assignments.some.records.some).toEqual({
      distributedQuantity: { gt: 0 }, point: { evidence: { some: approved } },
    });
    expect(args.select.batch.select.assignments.select.records.select.point.select.evidence.where).toEqual(approved);
    expect(page.nextSkip).toBe(1);
    expect(page.items).toHaveLength(1);
    expect(page.items[0].photos[0]).toMatchObject({ pointName: 'A', tripCode: 'T1', imageUrl: '/api/uploads/a.jpg' });
    prisma.donation.findMany.mockResolvedValue([]);
    expect(await service.getDonationEvidence('u2', { skip: 0, take: 4, trackingId: 'don-1' }))
      .toEqual({ items: [], nextSkip: null });
    expect(prisma.donation.findMany.mock.calls[1][0].where).toMatchObject({ donorId: 'u2', trackingId: 'DON-1' });
  });
});

describe('Campaign cards', () => {
  it('uses one query for card details, keeps all ten results and omits a duplicate text list', async () => {
    const { service, prisma } = setup();
    const events = Array.from({ length: 10 }, (_, i) => ({
      id: String(i), title: 'Bếp ăn ' + i, imageUrl: '/api/uploads/banner.jpg',
      startDate: now, organization: { name: 'Hội' }, category: 'food_water', location: 'Huế',
      status: 'PUBLISHED', volunteerRoles: [{ name: 'Hậu cần', quantity: 3, _count: { applications: 1 } }],
      _count: { donations: 1, volunteerApplications: 1 },
      donationNeeds: [{ targetQuantity: 100, donations: [{ receivedQuantity: 25 }],
        itemType: { name: 'Gạo' }, unit: { name: 'kg' } }],
    }));
    prisma.event.findMany.mockResolvedValue([...events, events[0]]);
    prisma.event.count.mockResolvedValue(10);
    const { campaigns, reply } = await service.generateReply('hiển thị các chiến dịch đang phát động', [], context);
    expect(campaigns).toHaveLength(10);
    expect(campaigns[0]).toMatchObject({
      organization: 'Hội', imageUrl: '/api/uploads/banner.jpg', title: 'Bếp ăn 0',
      needs: [{ item: 'Gạo', unit: 'kg', remaining: 75 }],
      volunteerRoles: [{ name: 'Hậu cần', remainingSlots: 2 }],
    });
    expect(reply).not.toContain('Bếp ăn');
    expect(prisma.event.findMany).toHaveBeenCalledOnce();
  });

  it('restricts ongoing campaigns to current dates and leaves custom filtering to the model', async () => {
    const { service, prisma } = setup();
    prisma.event.findMany.mockResolvedValue([]);
    prisma.event.count.mockResolvedValue(0);
    const result = await service.chatGuest('Các chiến dịch đang diễn ra?');
    expect(result.campaigns).toEqual([]);
    expect(prisma.event.findMany.mock.calls[0][0].where).toMatchObject({
      status: 'PUBLISHED',
      AND: [{ startDate: { lte: expect.any(Date) } }, { OR: [{ endDate: null }, { endDate: { gte: expect.any(Date) } }] }],
    });
    expect(plainCampaignSearch('Các chiến dịch đang diễn ra tại Huế?')).toBeNull();
  });
});
