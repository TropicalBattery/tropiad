import { requireAdminSession } from "@/lib/admin/require-admin";
import { apiError, apiSuccess } from "@/lib/api/response";
import { generateCaption, type Platform } from "@/lib/agents/copywriter";
import { produceVisual } from "@/lib/agents/visual";
import { createAdminClient } from "@/lib/supabase/admin";
import { getSingleCompanyId } from "@/lib/config/single-company";

export const maxDuration = 300;
export const dynamic = "force-dynamic";

function toPlatform(value: string | null | undefined): Platform {
  const normalized = (value ?? "instagram").trim().toLowerCase();
  if (normalized === "linkedin") return "linkedin";
  if (normalized === "x" || normalized === "twitter") return "x";
  if (normalized === "facebook") return "facebook";
  return "instagram";
}

/**
 * Local-only helper for Phase 2.3 live UAT posts that intentionally have
 * run_id=null so production cron cannot own them. Gate 1 approve will not
 * call advanceRun without a run_id; this endpoint performs caption + visual
 * for one approved post using the real production functions.
 */
export async function POST(request: Request) {
  if (process.env.NODE_ENV === "production") {
    return apiError("Live UAT advance is local-development only.", 403);
  }

  const session = await requireAdminSession();
  if (!session) {
    return apiError("Unauthorized.", 401);
  }

  let body: { postId?: string };
  try {
    body = (await request.json()) as { postId?: string };
  } catch {
    return apiError("Invalid JSON body.", 400);
  }

  const postId = body.postId?.trim();
  if (!postId) {
    return apiError("postId is required.", 400);
  }

  const admin = createAdminClient();
  const companyId = getSingleCompanyId();

  const { data: post, error: postError } = await admin
    .from("posts")
    .select("*")
    .eq("id", postId)
    .eq("company_id", companyId)
    .maybeSingle();

  if (postError || !post) {
    return apiError(postError?.message ?? "Post not found.", 404);
  }

  if (post.run_id) {
    return apiError(
      "This helper is only for isolated live-UAT posts with run_id=null. Use the normal Gate 1 approve → advanceRun path for cron-owned runs.",
      400
    );
  }

  if (post.gate1_status !== "approved") {
    return apiError("Gate 1 must be approved before local advance.", 400);
  }

  if (post.content_type?.toLowerCase() === "video") {
    return apiError("Video generation is disabled for this live UAT.", 400);
  }

  const { data: brand, error: brandError } = await admin
    .from("brand_configs")
    .select("*")
    .eq("company_id", companyId)
    .single();
  if (brandError || !brand) {
    return apiError(brandError?.message ?? "Brand config missing.", 500);
  }

  try {
    await admin
      .from("posts")
      .update({
        pipeline_stage: "copywriting",
        updated_at: new Date().toISOString(),
      })
      .eq("id", postId);

    await generateCaption(
      companyId,
      postId,
      toPlatform(post.platform),
      post.concept ?? ""
    );

    await produceVisual({
      postId,
      companyId,
      brandConfig: brand,
      concept: post.concept ?? "",
      contentType: "image",
    });

    const { data: refreshed } = await admin
      .from("posts")
      .select(
        "id, gate1_status, gate2_status, pipeline_stage, image_url, caption, hashtags, production_mode, creative_style, media_provider, featured_product_id, error_message"
      )
      .eq("id", postId)
      .single();

    return apiSuccess({
      post: refreshed,
      message: "Local live-UAT caption + visual production completed.",
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await admin
      .from("posts")
      .update({
        pipeline_stage: "failed",
        error_message: message.slice(0, 500),
        updated_at: new Date().toISOString(),
      })
      .eq("id", postId);
    return apiError(message, 500);
  }
}
