import { NextResponse } from "next/server";

import { createAdminClient } from "@/lib/supabase/admin";
import {
  extractZernioSignature,
  getZernioWebhookSecret,
  verifyZernioWebhookSignature,
} from "@/lib/zernio/webhook-verify";

type ZernioWebhookPayload = {
  id?: string;
  event?: string;
  zernio_post_id?: string;
  post_id?: string;
  post?: { id?: string; _id?: string };
  status?: string;
  test?: boolean;
};

function extractZernioPostId(payload: ZernioWebhookPayload): string | null {
  return (
    payload.zernio_post_id ??
    payload.post_id ??
    payload.post?.id ??
    payload.post?._id ??
    null
  );
}

/**
 * Zernio signed webhook receiver.
 * Requires ZERNIO_WEBHOOK_SECRET and matching X-Zernio-Signature (HMAC-SHA256).
 * Configure the same secret on the Zernio webhook endpoint settings.
 */
export async function POST(request: Request) {
  try {
    const secret = getZernioWebhookSecret();
    if (!secret) {
      console.error(
        "[webhook] ZERNIO_WEBHOOK_SECRET is not configured — rejecting delivery."
      );
      return NextResponse.json(
        { error: "Webhook secret not configured." },
        { status: 503 }
      );
    }

    const rawBody = await request.text();
    const signature = extractZernioSignature(request);
    if (
      !verifyZernioWebhookSignature({
        rawBody,
        signatureHeader: signature,
        secret,
      })
    ) {
      return NextResponse.json({ error: "Invalid signature." }, { status: 401 });
    }

    let payload: ZernioWebhookPayload;
    try {
      payload = JSON.parse(rawBody) as ZernioWebhookPayload;
    } catch {
      return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
    }

    // Test deliveries from Zernio dashboard — acknowledge without mutation.
    if (payload.event === "webhook.test" || payload.test === true) {
      return NextResponse.json({ ok: true, test: true }, { status: 200 });
    }

    const zernioPostId = extractZernioPostId(payload);
    if (!zernioPostId) {
      // Acknowledge unknown shapes that are signed but not post lifecycle events.
      if (payload.event && !payload.event.startsWith("post.")) {
        return NextResponse.json({ ok: true, ignored: true }, { status: 200 });
      }
      return NextResponse.json(
        { error: "Missing Zernio post ID in webhook payload." },
        { status: 400 }
      );
    }

    const supabase = createAdminClient();
    const publishedAt = new Date().toISOString();

    const { data: post, error: findError } = await supabase
      .from("posts")
      .select("id, pipeline_stage, zernio_post_id")
      .eq("zernio_post_id", zernioPostId)
      .maybeSingle();

    if (findError) {
      return NextResponse.json({ error: findError.message }, { status: 500 });
    }

    if (!post) {
      // Signed but unknown id — do not create records; acknowledge to stop retries for orphans.
      return NextResponse.json(
        { ok: true, matched: false },
        { status: 200 }
      );
    }

    const event = (payload.event ?? "").toLowerCase();
    if (event.includes("fail")) {
      const { error: failError } = await supabase
        .from("posts")
        .update({
          error_message: `Zernio webhook: ${payload.event ?? "post.failed"}`,
          updated_at: publishedAt,
        })
        .eq("id", post.id)
        .eq("zernio_post_id", zernioPostId);

      if (failError) {
        return NextResponse.json({ error: failError.message }, { status: 500 });
      }
      return NextResponse.json({ ok: true, status: "failed_recorded" }, { status: 200 });
    }

    const { error: updateError } = await supabase
      .from("posts")
      .update({
        published_at: publishedAt,
        pipeline_stage: "published",
        error_message: null,
        updated_at: publishedAt,
      })
      .eq("id", post.id)
      .eq("zernio_post_id", zernioPostId);

    if (updateError) {
      return NextResponse.json({ error: updateError.message }, { status: 500 });
    }

    return NextResponse.json({ ok: true }, { status: 200 });
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Webhook processing failed.";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
