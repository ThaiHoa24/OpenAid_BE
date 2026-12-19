import { NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { describe, expect, it, vi } from 'vitest';
import type { PrismaService } from '../../database/prisma.service.js';
import type { OrganizationAccessService } from '../organizations/organization-access.service.js';
import type { TransparencyRepository } from '../transparency/transparency.repository.js';
import { AiService } from './ai.service.js';

function setup() {
  const prisma = {
    chatConversation: { findMany: vi.fn(), findUnique: vi.fn() },
    chatMessage: { findMany: vi.fn() },
  };
  const service = new AiService(
    { get: vi.fn() } as unknown as ConfigService,
    prisma as unknown as PrismaService,
    {} as OrganizationAccessService,
    {} as TransparencyRepository,
  );
  return { service, prisma };
}

const updatedAt = new Date('2026-12-01T00:00:00Z');
const summary = { id: 'conversation-1', title: 'Hỗ trợ cộng đồng', updatedAt };

describe('AI conversation history', () => {
  it('selects only sidebar metadata and returns the offset for the next page', async () => {
    const { service, prisma } = setup();
    prisma.chatConversation.findMany.mockResolvedValue([
      summary,
      { ...summary, id: 'conversation-2' },
    ]);

    await expect(service.listConversations('user-1', { skip: 2, take: 1, q: ' Hỗ trợ ' }))
      .resolves.toEqual({ items: [summary], hasMore: true, nextSkip: 3 });
    expect(prisma.chatConversation.findMany).toHaveBeenCalledWith({
      where: {
        userId: 'user-1',
        OR: [
          { title: { contains: 'Hỗ trợ', mode: 'insensitive' } },
          { messages: { some: { content: { contains: 'Hỗ trợ', mode: 'insensitive' } } } },
        ],
      },
      orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
      select: { id: true, title: true, updatedAt: true },
      skip: 2,
      take: 2,
    });
  });

  it('loads sorted and serialized messages for the owner', async () => {
    const { service, prisma } = setup();
    prisma.chatConversation.findUnique.mockResolvedValue({ ...summary, messages: [
      { id: 'message-1', role: 'ASSISTANT', content: 'Xin chào', createdAt: updatedAt, feedback: 'LIKE' },
    ] });

    await expect(service.getConversation('user-1', summary.id)).resolves.toEqual({
      ...summary,
      messages: [
        { id: 'message-1', role: 'assistant', content: 'Xin chào', createdAt: updatedAt.toISOString(), feedback: 'like' },
      ],
    });
    expect(prisma.chatConversation.findUnique).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: summary.id, userId: 'user-1' },
      select: expect.objectContaining({
        messages: expect.objectContaining({ orderBy: { createdAt: 'asc' } }),
      }),
    }));
    expect(prisma.chatMessage.findMany).not.toHaveBeenCalled();
  });

  it('returns 404 for a conversation outside the account before querying messages', async () => {
    const { service, prisma } = setup();
    prisma.chatConversation.findUnique.mockResolvedValue(null);

    await expect(service.getConversation('other-user', summary.id)).rejects.toBeInstanceOf(NotFoundException);
    expect(prisma.chatConversation.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: summary.id, userId: 'other-user' } }),
    );
    expect(prisma.chatMessage.findMany).not.toHaveBeenCalled();
  });
});
