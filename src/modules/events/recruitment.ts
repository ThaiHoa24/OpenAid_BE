import type { Prisma } from '@prisma/client';

// Join the per-role counts into a campaign page, without loading applicant records.
export const recruitmentSelect = {
  quantity: true,
  _count: { select: { applications: { where: { status: 'APPROVED' } } } },
} satisfies Prisma.VolunteerRoleSelect;

type Role = Prisma.VolunteerRoleGetPayload<{
  select: typeof recruitmentSelect;
}>;

export function recruitmentTotals(roles: Role[]) {
  return {
    totalRequiredVolunteers: roles.reduce(
      (sum, role) => sum + role.quantity,
      0,
    ),
    totalApprovedVolunteers: roles.reduce(
      (sum, role) => sum + role._count.applications,
      0,
    ),
  };
}
