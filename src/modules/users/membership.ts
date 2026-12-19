import type { Prisma } from '@prisma/client';

export const membershipSelection = {
  select: {
    organizationId: true,
    role: true,
    organization: {
      select: {
        id: true,
        name: true,
        code: true,
        status: true,
      },
    },
  },
  orderBy: { createdAt: 'desc' },
} satisfies Prisma.OrganizationMemberFindManyArgs;

export function toMembership(
  m: Prisma.OrganizationMemberGetPayload<typeof membershipSelection>,
) {
  return {
    organizationId: m.organizationId,
    organizationName: m.organization.name,
    organizationCode: m.organization.code,
    organizationStatus: m.organization.status,
    role: m.role,
  };
}
