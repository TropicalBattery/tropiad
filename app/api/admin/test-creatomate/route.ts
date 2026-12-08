import { NextResponse } from "next/server";

import { assertAuthorizedPaidTestGeneration } from "@/lib/api/authorized-test-generation";

/** Never statically generate — a previous GET handler ran Creatomate during `next build`. */
export const dynamic = "force-dynamic";
export const fetchCache = "force-no-store";
export const runtime = "nodejs";
export const maxDuration = 60;

/**
 * Safe probe only. Does not call Creatomate or any paid API.
 * Ordinary page loads / static generation must never trigger renders.
 */
export async function GET() {
  return NextResponse.json(
    {
      ok: true,
      generation: "disabled_on_get",
      message:
        "Creatomate test renders require an explicitly authorized POST. GET never initiates external generation.",
      howToAuthorize: {
        method: "POST",
        headers: [
          "Authorization: Bearer <CRON_SECRET>",
          "or x-tropiad-test-secret: <CRON_SECRET>",
        ],
        env: "ALLOW_PAID_TEST_GENERATION=true (local only)",
        body: { iAuthorizePaidGeneration: true },
      },
    },
    { status: 200 }
  );
}

/**
 * Explicit paid Creatomate render test. Blocked unless local authorization flags + secret + body confirmation are present.
 */
export async function POST(request: Request) {
  const authError = assertAuthorizedPaidTestGeneration(request);
  if (authError) {
    return authError;
  }

  let body: {
    iAuthorizePaidGeneration?: unknown;
    videoSource?: unknown;
    text1?: unknown;
    text2?: unknown;
  } = {};
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return NextResponse.json(
      {
        error:
          'JSON body required with { "iAuthorizePaidGeneration": true }.',
      },
      { status: 400 }
    );
  }

  if (body.iAuthorizePaidGeneration !== true) {
    return NextResponse.json(
      {
        error:
          'Explicit confirmation required: { "iAuthorizePaidGeneration": true }.',
      },
      { status: 400 }
    );
  }

  const apiKey = process.env.CREATOMATE_API_KEY;
  const templateId = process.env.CREATOMATE_TEMPLATE_ID;

  if (!apiKey || !templateId) {
    return NextResponse.json(
      {
        error: "Missing env vars",
        hasApiKey: Boolean(apiKey),
        hasTemplateId: Boolean(templateId),
      },
      { status: 400 }
    );
  }

  const videoSource =
    typeof body.videoSource === "string" && body.videoSource.trim()
      ? body.videoSource.trim()
      : null;
  if (!videoSource) {
    return NextResponse.json(
      {
        error:
          "videoSource is required for authorized Creatomate test renders (no hardcoded media).",
      },
      { status: 400 }
    );
  }

  const text1 =
    typeof body.text1 === "string" && body.text1.trim()
      ? body.text1.trim()
      : "Authorized Creatomate test";
  const text2 =
    typeof body.text2 === "string" && body.text2.trim()
      ? body.text2.trim()
      : "tropiAd";

  try {
    console.log(
      "[test-creatomate] Authorized POST — sending Creatomate render request"
    );
    const response = await fetch("https://api.creatomate.com/v2/renders", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        template_id: templateId,
        modifications: {
          "Video.source": videoSource,
          "Text-1.text": text1,
          "Text-2.text": text2,
        },
      }),
    });

    const data = await response.json();
    console.log("[test-creatomate] Response status:", response.status);

    return NextResponse.json(
      { success: response.ok, status: response.status, data },
      { status: response.ok ? 200 : response.status }
    );
  } catch (err) {
    console.error("[test-creatomate] Error:", err);
    return NextResponse.json(
      { success: false, error: String(err) },
      { status: 500 }
    );
  }
}
