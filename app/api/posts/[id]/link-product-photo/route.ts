import { requirePostMutationAccess } from "@/lib/api/require-post-access";
import { apiError, apiSuccess } from "@/lib/api/response";
import {
  extractTargetSkuFromPost,
  stripTechnicalResolveWarnings,
} from "@/lib/products/photo-readiness";
import type { Json } from "@/lib/supabase/types";

export const dynamic = "force-dynamic";

type RouteContext = {
  params: { id: string };
};

/**
 * Link an existing concept to a confirmed, active product photograph without
 * regenerating the concept or calling Claude.
 */
export async function POST(request: Request, { params }: RouteContext) {
  try {
    const access = await requirePostMutationAccess(params.id);
    if (!access.ok) {
      return access.response;
    }

    const { admin, post, companyId } = access;
    const body = (await request.json().catch(() => ({}))) as {
      photoId?: string;
      productPhotoId?: string;
    };
    const requestedPhotoId = (body.photoId ?? body.productPhotoId ?? "").trim();

    const targetSku = extractTargetSkuFromPost(post);

    let photoQuery = admin
      .from("product_photos")
      .select("id, name, sku, role, match_status, active, photo_url, optimized_url")
      .eq("company_id", companyId)
      .eq("match_status", "confirmed")
      .eq("active", true);

    if (requestedPhotoId.length > 0) {
      photoQuery = photoQuery.eq("id", requestedPhotoId);
    } else if (targetSku) {
      photoQuery = photoQuery.ilike("sku", targetSku);
    } else {
      return apiError(
        "No target SKU or photoId provided to link a product photograph.",
        400
      );
    }

    const { data: candidates, error: photoError } = await photoQuery
      .order("role", { ascending: true })
      .order("created_at", { ascending: true })
      .limit(5);

    if (photoError) {
      return apiError(photoError.message, 500);
    }

    const chosen =
      candidates?.find((p) => p.role === "primary") ?? candidates?.[0] ?? null;

    if (!chosen) {
      return apiError(
        targetSku
          ? `No confirmed active product photograph is available for SKU ${targetSku}. Confirm and activate it in Product Photos first.`
          : "Selected product photograph must be confirmed and active before linking.",
        409
      );
    }

    // If an explicit photoId was passed for a post with an intended SKU, verify exact SKU match.
    if (
      targetSku &&
      chosen.sku &&
      chosen.sku.trim().toUpperCase() !== targetSku.trim().toUpperCase()
    ) {
      return apiError(
        `Photo SKU (${chosen.sku}) does not match this concept's intended SKU (${targetSku}). Refusing substitution.`,
        409
      );
    }

    const existingBrief =
      post.creative_brief &&
      typeof post.creative_brief === "object" &&
      !Array.isArray(post.creative_brief)
        ? (post.creative_brief as Record<string, unknown>)
        : {};

    const nextBrief: Record<string, unknown> = {
      ...existingBrief,
      production_mode: "protected_product",
      featured_product_sku: chosen.sku ?? targetSku ?? undefined,
    };

    const cleanedConcept = stripTechnicalResolveWarnings(post.concept);
    const now = new Date().toISOString();

    const { data: updatedPost, error: updateError } = await admin
      .from("posts")
      .update({
        featured_product_id: chosen.id,
        production_mode: "protected_product",
        creative_brief: nextBrief as Json,
        concept: cleanedConcept || post.concept,
        updated_at: now,
      })
      .eq("id", post.id)
      .eq("company_id", companyId)
      .select("*")
      .single();

    if (updateError || !updatedPost) {
      return apiError(
        updateError?.message ?? "Failed to link product photograph.",
        500
      );
    }

    return apiSuccess({
      post: updatedPost,
      productPhoto: {
        id: chosen.id,
        name: chosen.name,
        sku: chosen.sku,
        url: chosen.optimized_url || chosen.photo_url || null,
      },
      message: `Linked confirmed active photograph for ${chosen.sku ?? chosen.name}. Ready for Gate 1 approval.`,
    });
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Failed to link product photograph.";
    return apiError(message, 500);
  }
}
