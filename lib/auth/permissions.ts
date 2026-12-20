import type { AppRole } from "@/lib/auth/roles";
import type { SessionUser } from "@/lib/auth/user";

/**
 * Permission matrix (single-tenant Tropical Battery).
 *
 * marketing = Reviewer, approver = Final approver (see canReview / canFinalApprove
 * in lib/auth/roles.ts, which the post routes enforce server-side).
 *
 * | Capability                    | marketing | approver | notes |
 * |------------------------------|-----------|----------|-------|
 * | View Content Workspace       | yes       | yes      |       |
 * | Approve / edit / reject idea | yes       | yes      | Gate 1 |
 * | Request creative changes     | yes       | yes      | Gate 2 |
 * | Approve / reject creative    | no        | yes      | Gate 2 final approval |
 * | Authorize publication        | no        | yes      | Explicit publish auth |
 * | Schedule / publish           | no        | yes      | Blocked in demo |
 * | Retry production             | yes       | yes      |       |
 * | Archive / restore            | yes       | yes      |       |
 * | Operator /admin tools        | yes*      | yes*     | *same roles today; canAccessOperatorTools |
 * | Live UAT                     | yes*      | yes*     | Operator tools |
 *
 * Membership: user must have a public.user_roles row for tenant
 * `tropical-battery` with role marketing|approver. Company access is
 * that membership binding — not merely matching SINGLE_COMPANY_ID.
 */

export type AppPermission =
  | "workspace.view"
  | "idea.approve"
  | "idea.edit"
  | "idea.reject"
  | "creative.approve"
  | "creative.edit"
  | "creative.reject"
  | "publication.authorize"
  | "publication.schedule"
  | "publication.publish"
  | "production.retry"
  | "content.archive"
  | "operator.tools"
  | "live_uat.manage";

const MARKETING_PERMISSIONS = new Set<AppPermission>([
  "workspace.view",
  "idea.approve",
  "idea.edit",
  "idea.reject",
  "creative.edit",
  "production.retry",
  "content.archive",
  "operator.tools",
  "live_uat.manage",
]);

const APPROVER_PERMISSIONS = new Set<AppPermission>([
  "workspace.view",
  "idea.approve",
  "idea.edit",
  "idea.reject",
  "creative.approve",
  "creative.edit",
  "creative.reject",
  "production.retry",
  "content.archive",
  "operator.tools",
  "live_uat.manage",
  "publication.authorize",
  "publication.schedule",
  "publication.publish",
]);

export function permissionsForRole(role: AppRole | null | undefined): Set<AppPermission> {
  if (role === "approver") {
    return APPROVER_PERMISSIONS;
  }
  if (role === "marketing") {
    return MARKETING_PERMISSIONS;
  }
  return new Set();
}

export function hasPermission(
  user: Pick<SessionUser, "role"> | null | undefined,
  permission: AppPermission
): boolean {
  if (!user?.role) {
    return false;
  }
  return permissionsForRole(user.role).has(permission);
}

/** True when session was resolved from a real tenant membership row. */
export function hasVerifiedCompanyMembership(
  user: SessionUser | null | undefined
): boolean {
  return Boolean(
    user &&
      user.role &&
      user.companyId &&
      user.companySlug &&
      user.membershipVerified !== false
  );
}
