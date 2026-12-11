import type { SupabaseClient } from "@supabase/supabase-js";
import type { Post, ProductPhoto } from "@/lib/supabase/types";

export type PostPhotoReadinessStatus =
  | "ready"
  | "linkable"
  | "photo_required"
  | "awaiting_confirmation"
  | "inactive"
  | "product_unavailable";

export type PostPhotoReadiness = {
  status: PostPhotoReadinessStatus;
  /** Short structured badge/title shown in Content Workspace & Overstock Tracker. */
  label: string;
  /** Clear actionable explanation for the operator. */
  message: string;
  /** True when Gate 1 approval / visual production must be blocked until resolved. */
  blocksProduction: boolean;
  /** True when a confirmed active photo already exists and can be linked with 1 click. */
  canLinkNow: boolean;
  sku: string | null;
  productName: string | null;
  candidatePhotoId: string | null;
  candidatePhotoUrl: string | null;
  actionLabel: string | null;
  actionHref: string | null;
};

const PRODUCT_RESOLVE_WARNING_RE =
  /\n*\[PRODUCT_RESOLVE_WARNING:[^\]]*\]\s*/gi;

/**
 * Remove internal technical `[PRODUCT_RESOLVE_WARNING: ...]` markers from
 * customer-facing copy, captions, and workspace display text.
 */
export function stripTechnicalResolveWarnings(
  text: string | null | undefined
): string {
  if (!text) return "";
  return text
    .replace(PRODUCT_RESOLVE_WARNING_RE, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function extractTargetSkuFromPost(post: Post): string | null {
  const ext = post as Post & {
    overstock_sku?: string | null;
    creative_brief?: Record<string, unknown> | null;
  };
  if (typeof ext.overstock_sku === "string" && ext.overstock_sku.trim()) {
    return ext.overstock_sku.trim().toUpperCase();
  }
  const briefSku = ext.creative_brief?.featured_product_sku;
  if (typeof briefSku === "string" && briefSku.trim()) {
    return briefSku.trim().toUpperCase();
  }
  const match = post.concept?.match(/FEATURE_PRODUCT:\s*SKU\s+([A-Za-z0-9._/-]+)/i);
  if (match?.[1]) {
    return match[1].trim().toUpperCase();
  }
  return null;
}

export function extractProductNameFromPost(post: Post): string | null {
  const ext = post as Post & {
    overstock_inventory_snapshot?: Record<string, unknown> | null;
  };
  const snapName = ext.overstock_inventory_snapshot?.product_name;
  if (typeof snapName === "string" && snapName.trim()) {
    return snapName.trim();
  }
  return null;
}

export function postRequiresAuthenticProductPhoto(post: Post): boolean {
  const ext = post as Post & {
    overstock_sku?: string | null;
    overstock_selection_id?: string | null;
    production_mode?: string | null;
    creative_brief?: Record<string, unknown> | null;
  };
  const isOverstock = Boolean(
    ext.overstock_sku ||
      ext.overstock_selection_id ||
      post.overstock_recommendation_id
  );
  const briefMode =
    typeof ext.creative_brief?.production_mode === "string"
      ? ext.creative_brief.production_mode
      : null;
  const isProtectedMode =
    ext.production_mode === "protected_product" ||
    briefMode === "protected_product";
  const hasBriefSku =
    typeof ext.creative_brief?.featured_product_sku === "string" &&
    ext.creative_brief.featured_product_sku.trim().length > 0;
  const hasLinkedProduct =
    typeof post.featured_product_id === "string" &&
    post.featured_product_id.trim().length > 0;
  return isOverstock || isProtectedMode || hasBriefSku || hasLinkedProduct;
}

export type MinimalPhotoRecord = Pick<
  ProductPhoto,
  | "id"
  | "name"
  | "sku"
  | "suggested_sku"
  | "match_status"
  | "active"
  | "role"
  | "photo_url"
  | "optimized_url"
  | "thumbnail_url"
>;

function pickBestPhoto(photos: MinimalPhotoRecord[]): MinimalPhotoRecord | null {
  if (photos.length === 0) return null;
  return (
    photos.find((p) => p.role === "primary") ??
    photos[0] ??
    null
  );
}

function photoPreviewUrl(photo: MinimalPhotoRecord | null): string | null {
  if (!photo) return null;
  return photo.thumbnail_url || photo.optimized_url || photo.photo_url || null;
}

/**
 * Evaluate photograph readiness for a single post against the company's
 * product_photos library and optional live inventory hold state.
 */
export function evaluatePostPhotoReadiness(params: {
  post: Post;
  photos: MinimalPhotoRecord[];
  companySlug: string;
  /** Optional map of UPPERCASE SKU -> whether SKU is currently available in inventory. */
  inventoryAvailableBySku?: Record<string, boolean>;
}): PostPhotoReadiness {
  const { post, photos, companySlug, inventoryAvailableBySku } = params;
  const sku = extractTargetSkuFromPost(post);
  const productName = extractProductNameFromPost(post);
  const requiresPhoto = postRequiresAuthenticProductPhoto(post);
  const photosHref = `/dashboard/${companySlug}/overstock?tab=photos`;

  // Already published / archived / rejected posts do not block production.
  if (
    post.published_at ||
    post.archived_at ||
    post.gate1_status === "rejected" ||
    post.gate2_status === "rejected" ||
    post.pipeline_stage === "rejected"
  ) {
    return {
      status: "ready",
      label: "Ready",
      message: "",
      blocksProduction: false,
      canLinkNow: false,
      sku,
      productName,
      candidatePhotoId: null,
      candidatePhotoUrl: null,
      actionLabel: null,
      actionHref: null,
    };
  }

  // Check explicit inventory unavailability / offer hold first for product concepts.
  const ext = post as Post & {
    offer_validation_status?: string | null;
    offer_validation_reason?: string | null;
  };
  if (
    requiresPhoto &&
    (ext.offer_validation_status === "held" ||
      (sku && inventoryAvailableBySku && inventoryAvailableBySku[sku] === false))
  ) {
    return {
      status: "product_unavailable",
      label: "Product unavailable",
      message:
        ext.offer_validation_reason ||
        `SKU ${sku ?? "product"} is currently unavailable in live inventory and cannot be produced.`,
      blocksProduction: true,
      canLinkNow: false,
      sku,
      productName,
      candidatePhotoId: null,
      candidatePhotoUrl: null,
      actionLabel: "Review overstock inventory",
      actionHref: `/dashboard/${companySlug}/overstock?tab=inventory`,
    };
  }

  // If the post already has a linked featured_product_id, verify that linked photo's status.
  if (post.featured_product_id) {
    const linked = photos.find((p) => p.id === post.featured_product_id) ?? null;
    if (linked) {
      if (linked.match_status === "confirmed" && linked.active) {
        return {
          status: "ready",
          label: "Photo ready",
          message: `Linked to confirmed active photograph for ${linked.sku ?? linked.name}.`,
          blocksProduction: false,
          canLinkNow: false,
          sku: sku ?? linked.sku?.trim().toUpperCase() ?? null,
          productName: productName ?? linked.name,
          candidatePhotoId: linked.id,
          candidatePhotoUrl: photoPreviewUrl(linked),
          actionLabel: null,
          actionHref: null,
        };
      }
      if (linked.match_status === "confirmed" && !linked.active) {
        return {
          status: "inactive",
          label: "Product photograph inactive",
          message: `The confirmed photograph for ${linked.sku ?? linked.name} is inactive. Activate it in Product Photos before production.`,
          blocksProduction: requiresPhoto,
          canLinkNow: false,
          sku: sku ?? linked.sku?.trim().toUpperCase() ?? null,
          productName: productName ?? linked.name,
          candidatePhotoId: linked.id,
          candidatePhotoUrl: photoPreviewUrl(linked),
          actionLabel: "Activate in Product Photos",
          actionHref: photosHref,
        };
      }
      return {
        status: "awaiting_confirmation",
        label: "Product photograph awaiting confirmation",
        message: `The photograph for ${linked.sku ?? linked.name} is awaiting operator SKU confirmation before advertising use.`,
        blocksProduction: requiresPhoto,
        canLinkNow: false,
        sku: sku ?? linked.sku?.trim().toUpperCase() ?? null,
        productName: productName ?? linked.name,
        candidatePhotoId: linked.id,
        candidatePhotoUrl: photoPreviewUrl(linked),
        actionLabel: "Confirm in Product Photos",
        actionHref: photosHref,
      };
    }
  }

  if (!requiresPhoto) {
    return {
      status: "ready",
      label: "No product photo required",
      message: "",
      blocksProduction: false,
      canLinkNow: false,
      sku,
      productName,
      candidatePhotoId: null,
      candidatePhotoUrl: null,
      actionLabel: null,
      actionHref: null,
    };
  }

  // Authentic product concept with no linked photo yet — inspect matches for its SKU.
  const matchingConfirmedActive: MinimalPhotoRecord[] = [];
  const matchingConfirmedInactive: MinimalPhotoRecord[] = [];
  const matchingUnconfirmed: MinimalPhotoRecord[] = [];

  if (sku) {
    for (const p of photos) {
      const pSku = p.sku?.trim().toUpperCase() ?? "";
      const sSku = p.suggested_sku?.trim().toUpperCase() ?? "";
      const matches = pSku === sku || sSku === sku;
      if (!matches) continue;
      if (p.match_status === "confirmed" && p.active && pSku === sku) {
        matchingConfirmedActive.push(p);
      } else if (p.match_status === "confirmed" && !p.active && pSku === sku) {
        matchingConfirmedInactive.push(p);
      } else {
        matchingUnconfirmed.push(p);
      }
    }
  }

  const bestActive = pickBestPhoto(matchingConfirmedActive);
  if (bestActive) {
    return {
      status: "linkable",
      label: "Confirmed photo ready to link",
      message: `A confirmed active photograph is now available for SKU ${sku}. Click "Link confirmed photo" before approving production (no concept regeneration required).`,
      blocksProduction: true,
      canLinkNow: true,
      sku,
      productName: productName ?? bestActive.name,
      candidatePhotoId: bestActive.id,
      candidatePhotoUrl: photoPreviewUrl(bestActive),
      actionLabel: "Link confirmed photo",
      actionHref: null,
    };
  }

  const bestInactive = pickBestPhoto(matchingConfirmedInactive);
  if (bestInactive) {
    return {
      status: "inactive",
      label: "Product photograph inactive",
      message: `SKU ${sku} has a confirmed photograph (${bestInactive.name}), but it is inactive. Activate it in Product Photos, then link it to this concept.`,
      blocksProduction: true,
      canLinkNow: false,
      sku,
      productName: productName ?? bestInactive.name,
      candidatePhotoId: bestInactive.id,
      candidatePhotoUrl: photoPreviewUrl(bestInactive),
      actionLabel: "Activate in Product Photos",
      actionHref: photosHref,
    };
  }

  const bestUnconfirmed = pickBestPhoto(matchingUnconfirmed);
  if (bestUnconfirmed) {
    return {
      status: "awaiting_confirmation",
      label: "Product photograph awaiting confirmation",
      message: `SKU ${sku} has an unconfirmed candidate photograph awaiting operator SKU verification and activation before production.`,
      blocksProduction: true,
      canLinkNow: false,
      sku,
      productName: productName ?? bestUnconfirmed.name,
      candidatePhotoId: bestUnconfirmed.id,
      candidatePhotoUrl: photoPreviewUrl(bestUnconfirmed),
      actionLabel: "Confirm in Product Photos",
      actionHref: photosHref,
    };
  }

  return {
    status: "photo_required",
    label: "Product photograph required",
    message: sku
      ? `No confirmed active photograph exists for SKU ${sku}. Upload, confirm, and activate the authentic product photo before producing this advertisement.`
      : "No confirmed active product photograph is linked. Confirm and activate the product photograph before production.",
    blocksProduction: true,
    canLinkNow: false,
    sku,
    productName,
    candidatePhotoId: null,
    candidatePhotoUrl: null,
    actionLabel: "Upload in Product Photos",
    actionHref: photosHref,
  };
}

export type WorkspacePhotoLibraryStats = {
  totalPhotos: number;
  activeConfirmedPhotoCount: number;
  confirmedInactivePhotoCount: number;
  awaitingConfirmationPhotoCount: number;
  unmatchedPhotoCount: number;
  /** Combined non-confirmed count (awaitingConfirmation + unmatched). */
  unconfirmedPhotoCount: number;
};

/**
 * Pure breakdown helper for product library readiness counts.
 */
export function summarizePhotoLibraryStats(
  photos: MinimalPhotoRecord[]
): WorkspacePhotoLibraryStats {
  let activeConfirmedPhotoCount = 0;
  let confirmedInactivePhotoCount = 0;
  let awaitingConfirmationPhotoCount = 0;
  let unmatchedPhotoCount = 0;

  for (const photo of photos) {
    if (photo.match_status === "confirmed") {
      if (photo.active && photo.sku && photo.sku.trim().length > 0) {
        activeConfirmedPhotoCount += 1;
      } else {
        confirmedInactivePhotoCount += 1;
      }
    } else if (
      photo.match_status === "suggested" ||
      photo.match_status === "ambiguous"
    ) {
      awaitingConfirmationPhotoCount += 1;
    } else {
      unmatchedPhotoCount += 1;
    }
  }

  return {
    totalPhotos: photos.length,
    activeConfirmedPhotoCount,
    confirmedInactivePhotoCount,
    awaitingConfirmationPhotoCount,
    unmatchedPhotoCount,
    unconfirmedPhotoCount: awaitingConfirmationPhotoCount + unmatchedPhotoCount,
  };
}

/**
 * Shared server-side loader for Content Workspace SSR and GET /workspace polling.
 */
export async function loadWorkspacePhotoContext(params: {
  admin: SupabaseClient;
  companyId: string;
  companySlug: string;
  posts: Post[];
}): Promise<{
  productPhotosById: Record<
    string,
    { id: string; name: string; sku: string | null; url: string | null }
  >;
  photoReadinessByPostId: Record<string, PostPhotoReadiness>;
  libraryStats: WorkspacePhotoLibraryStats;
}> {
  const { data: allPhotosRaw } = await params.admin
    .from("product_photos")
    .select(
      "id, name, sku, suggested_sku, match_status, active, role, photo_url, optimized_url, thumbnail_url"
    )
    .eq("company_id", params.companyId);

  const allPhotos = (allPhotosRaw ?? []) as MinimalPhotoRecord[];
  const libraryStats = summarizePhotoLibraryStats(allPhotos);

  const linkedIds = new Set(
    params.posts
      .map((p) => p.featured_product_id)
      .filter((id): id is string => typeof id === "string" && id.length > 0)
  );

  const productPhotosById: Record<
    string,
    { id: string; name: string; sku: string | null; url: string | null }
  > = {};

  for (const photo of allPhotos) {
    if (linkedIds.has(photo.id)) {
      productPhotosById[photo.id] = {
        id: photo.id,
        name: photo.name,
        sku: photo.sku,
        url: photo.optimized_url || photo.photo_url || null,
      };
    }
  }

  const photoReadinessByPostId: Record<string, PostPhotoReadiness> = {};
  for (const post of params.posts) {
    const readiness = evaluatePostPhotoReadiness({
      post,
      photos: allPhotos,
      companySlug: params.companySlug,
    });
    if (readiness.status !== "ready") {
      photoReadinessByPostId[post.id] = readiness;
    }
  }

  return {
    productPhotosById,
    photoReadinessByPostId,
    libraryStats,
  };
}
