import { apiError } from "@/lib/api/response";
import {
  hasPermission,
  hasVerifiedCompanyMembership,
  type AppPermission,
} from "@/lib/auth/permissions";
import { isAllowedAppRole } from "@/lib/auth/roles";
import { getSessionUserResult, type SessionUser } from "@/lib/auth/session";
import { getSingleCompanyId } from "@/lib/config/single-company";
import { createAdminClient } from "@/lib/supabase/admin";
import {
  isTransientNetworkError,
  withSupabaseTransientRetry,
} from "@/lib/supabase/resilience";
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
 * Distinguishes transient Supabase/network errors (503) from missing auth (401).
 */
export async function requirePostMutationAccess(
  postId: string,
  permission?: AppPermission
): Promise<PostAccessOk | PostAccessErr> {
  const sessionRes = await getSessionUserResult();
  if (sessionRes.status === "unavailable") {
    return {
      ok: false,
      response: apiError(
        "Temporary database/auth connectivity interruption. Please retry in a moment.",
        503
      ),
    };
  }
  const sessionUser =
    sessionRes.status === "authenticated" ? sessionRes.user : null;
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

  const { data: post, error } = await withSupabaseTransientRetry(
    async () =>
      await admin.from("posts").select("*").eq("id", postId).maybeSingle(),
    { label: `requirePostMutationAccess.post(${postId})` }
  );

  if (error) {
    return {
      ok: false,
      response: apiError(
        error.message,
        isTransientNetworkError(error) ? 503 : 500
      ),
    };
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
  const sessionRes = await getSessionUserResult();
  if (sessionRes.status === "unavailable") {
    return {
      ok: false,
      response: apiError(
        "Temporary database/auth connectivity interruption. Please retry in a moment.",
        503
      ),
    };
  }
  const sessionUser =
    sessionRes.status === "authenticated" ? sessionRes.user : null;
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
