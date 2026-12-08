import { apiError } from "@/lib/api/response";
import {
  hasPermission,
  hasVerifiedCompanyMembership,
  type AppPermission,
} from "@/lib/auth/permissions";
import { isAllowedAppRole } from "@/lib/auth/roles";
import { getSessionUser, type SessionUser } from "@/lib/auth/session";
import { getSingleCompanyId } from "@/lib/config/single-company";
import { createAdminClient } from "@/lib/supabase/admin";
import type { Post } from "@/lib/supabase/types";

export type PostAccessOk = {
  ok: true;
  sessionUser: SessionUser;
  companyId: string;
  post: Post;
  admin: ReturnType<typeof createAdminClient>;
};

export type PostAccessErr = {
  ok: false;
  response: Response;
};

function unauthorizedMembership(): PostAccessErr {
  return {
    ok: false,
    response: apiError(
      "Unauthorized. No verified Tropical Battery membership for this account.",
      401
    ),
  };
}

/**
 * Authenticated session + verified tenant membership + post ownership.
 * Company access comes from user_roles membership, then pinned company binding.
 */
export async function requirePostMutationAccess(
  postId: string,
  permission?: AppPermission
): Promise<PostAccessOk | PostAccessErr> {
  const sessionUser = await getSessionUser();
  if (!sessionUser || !isAllowedAppRole(sessionUser.role)) {
    return { ok: false, response: apiError("Unauthorized.", 401) };
  }

  if (!hasVerifiedCompanyMembership(sessionUser)) {
    return unauthorizedMembership();
  }

  if (permission && !hasPermission(sessionUser, permission)) {
    return {
      ok: false,
      response: apiError("Forbidden for this role.", 403),
    };
  }

  if (!postId?.trim()) {
    return { ok: false, response: apiError("Post id is required.", 400) };
  }

  const companyId = sessionUser.companyId!;
  if (companyId !== getSingleCompanyId()) {
    return {
      ok: false,
      response: apiError("Company membership does not match application pin.", 403),
    };
  }

  const admin = createAdminClient();

  const { data: post, error } = await admin
    .from("posts")
    .select("*")
    .eq("id", postId)
    .maybeSingle();

  if (error) {
    return { ok: false, response: apiError(error.message, 500) };
  }

  if (!post) {
    return { ok: false, response: apiError("Post not found.", 404) };
  }

  if (post.company_id !== companyId) {
    return {
      ok: false,
      response: apiError("Post does not belong to the authorised company.", 403),
    };
  }

  return {
    ok: true,
    sessionUser,
    companyId,
    post: post as Post,
    admin,
  };
}

/** Session + verified membership for company-scoped mutations. */
export async function requireAppSession(
  permission?: AppPermission
): Promise<
  | { ok: true; sessionUser: SessionUser; companyId: string }
  | PostAccessErr
> {
  const sessionUser = await getSessionUser();
  if (!sessionUser || !isAllowedAppRole(sessionUser.role)) {
    return { ok: false, response: apiError("Unauthorized.", 401) };
  }

  if (!hasVerifiedCompanyMembership(sessionUser)) {
    return unauthorizedMembership();
  }

  if (permission && !hasPermission(sessionUser, permission)) {
    return {
      ok: false,
      response: apiError("Forbidden for this role.", 403),
    };
  }

  const companyId = sessionUser.companyId!;
  if (companyId !== getSingleCompanyId()) {
    return {
      ok: false,
      response: apiError("Company membership does not match application pin.", 403),
    };
  }

  return {
    ok: true,
    sessionUser,
    companyId,
  };
}
