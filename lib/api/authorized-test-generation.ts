import { NextResponse } from "next/server";

/**
 * Guards for endpoints that can incur external media-generation charges.
 * Builds, static generation, and casual GET/page loads must never reach paid APIs.
 */
export function assertAuthorizedPaidTestGeneration(request: Request): NextResponse | null {
  const enabled =
    process.env.ALLOW_PAID_TEST_GENERATION === "true" ||
    process.env.CREATIVE_PAID_IMAGE_TESTING === "true";

  if (!enabled) {
    return NextResponse.json(
      {
        error:
          "Paid test generation is disabled. Set ALLOW_PAID_TEST_GENERATION=true (local only) and call POST with explicit authorization.",
      },
      { status: 403 }
    );
  }

  const secret = process.env.CRON_SECRET?.trim();
  const headerSecret = request.headers.get("x-tropiad-test-secret")?.trim();
  const auth = request.headers.get("authorization");
  const bearer =
    auth && auth.toLowerCase().startsWith("bearer ")
      ? auth.slice(7).trim()
      : null;

  if (!secret || (headerSecret !== secret && bearer !== secret)) {
    return NextResponse.json(
      {
        error:
          "Missing or invalid authorization. Provide Authorization: Bearer <CRON_SECRET> or x-tropiad-test-secret.",
      },
      { status: 401 }
    );
  }

  return null;
}

export async function requirePaidTestConfirmation(
  request: Request
): Promise<NextResponse | null> {
  let body: unknown = null;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json(
      {
        error:
          'JSON body required with { "iAuthorizePaidGeneration": true }.',
      },
      { status: 400 }
    );
  }

  if (
    !body ||
    typeof body !== "object" ||
    Array.isArray(body) ||
    (body as { iAuthorizePaidGeneration?: unknown }).iAuthorizePaidGeneration !==
      true
  ) {
    return NextResponse.json(
      {
        error:
          'Explicit confirmation required: { "iAuthorizePaidGeneration": true }.',
      },
      { status: 400 }
    );
  }

  return null;
}
