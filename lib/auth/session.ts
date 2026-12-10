import { NextResponse } from "next/server";

import { canAccessOperatorTools } from "@/lib/auth/roles";
import { createAdminClient, createServerClient } from "@/lib/supabase/server";
import {
  isTransientNetworkError,
  withTransientRetry,
} from "@/lib/supabase/resilience";

import { getProfileForClient } from "./profile";
import type { SessionUser } from "./user";

export type { SessionUser } from "./user";

export class AuthServiceUnavailableError extends Error {
  readonly status = 503;
  readonly code = "AUTH_CONNECTIVITY_UNAVAILABLE";
  readonly isTransient = true;

  constructor(message = "Temporary connection issue verifying your session.") {
    super(message);
    this.name = "AuthServiceUnavailableError";
  }
}

export type SessionLookupResult =
  | { status: "authenticated"; user: SessionUser }
  | { status: "unauthenticated"; user: null }
  | { status: "unavailable"; user: null; error: AuthServiceUnavailableError };

export async function getSessionUserResult(options?: {
  maxAttempts?: number;
  baseDelayMs?: number;
  sleep?: (ms: number) => Promise<void>;
}): Promise<SessionLookupResult> {
  const supabase = await createServerClient();

  let user: { id: string; email?: string | null } | null = null;
  try {
    const authResult = await withTransientRetry(
      async () => {
        const res = await supabase.auth.getUser();
        if (res.error && isTransientNetworkError(res.error)) {
          throw res.error;
        }
        return res;
      },
      {
        label: "supabase.auth.getUser",
        maxAttempts: options?.maxAttempts ?? 3,
        baseDelayMs: options?.baseDelayMs ?? 200,
        maxDelayMs: 1_200,
        sleep: options?.sleep,
      }
    );
    user = authResult.data.user;
  } catch (error) {
    if (isTransientNetworkError(error)) {
      return {
        status: "unavailable",
        user: null,
        error: new AuthServiceUnavailableError(
          "Temporary connection issue verifying your session. Retrying shortly."
        ),
      };
    }
    return { status: "unauthenticated", user: null };
  }

  if (!user?.email) {
    return { status: "unauthenticated", user: null };
  }

  try {
    const admin = createAdminClient();
    const profile = await withTransientRetry(
      () => getProfileForClient(admin, user.id, user.email!),
      {
        label: "getProfileForClient",
        maxAttempts: options?.maxAttempts ?? 3,
        baseDelayMs: options?.baseDelayMs ?? 200,
        maxDelayMs: 1_200,
        sleep: options?.sleep,
      }
    );
    if (!profile) {
      return { status: "unauthenticated", user: null };
    }
    return { status: "authenticated", user: profile };
  } catch (error) {
    if (isTransientNetworkError(error)) {
      return {
        status: "unavailable",
        user: null,
        error: new AuthServiceUnavailableError(
          "Temporary connection issue loading your account profile. Retrying shortly."
        ),
      };
    }
    throw error;
  }
}

export async function getSessionUser(): Promise<SessionUser | null> {
  const result = await getSessionUserResult();
  return result.status === "authenticated" ? result.user : null;
}

/**
 * Fail-closed operator guard that distinguishes genuine authentication/role
 * failures (401) from transient Supabase connectivity outages (503).
 */
export async function requireOperatorSession(): Promise<
  | { ok: true; user: SessionUser }
  | { ok: false; response: NextResponse }
> {
  const result = await getSessionUserResult();

  if (result.status === "unavailable") {
    return {
      ok: false,
      response: NextResponse.json(
        {
          data: null,
          error: result.error.message,
          code: result.error.code,
          transient: true,
        },
        { status: 503 }
      ),
    };
  }

  if (result.status !== "authenticated" || !canAccessOperatorTools(result.user.role)) {
    return {
      ok: false,
      response: NextResponse.json(
        { data: null, error: "Unauthorized" },
        { status: 401 }
      ),
    };
  }

  return { ok: true, user: result.user };
}
