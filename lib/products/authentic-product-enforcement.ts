export type AuthenticProductCandidate = {
  photoId: string;
  sku: string;
  name: string;
  description: string | null;
  role: string | null;
  recentlyFeatured: boolean;
};

export type AuthenticProductConceptRow = {
  index: number;
  content_type: string;
  content_category: string;
  featured_product_id: string | null;
  production_mode?: string | null;
  creative_brief?: {
    production_mode?: string | null;
    featured_product_sku?: string | null;
  } | null;
};

export type AuthenticProductMixValidation = {
  ok: boolean;
  targetCount: number;
  actualCount: number;
  missingCount: number;
  distinctSkuCount: number;
  usedSkus: string[];
  /** Indices within regularPosts (0..6) that already satisfy authentic product requirements. */
  validIndices: number[];
  /** Best next distinct SKUs to assign if a corrective pass is required. */
  suggestedNextCandidates: AuthenticProductCandidate[];
  violations: string[];
};

export class AuthenticProductMixValidationError extends Error {
  readonly validation: AuthenticProductMixValidation;

  constructor(validation: AuthenticProductMixValidation) {
    super(
      `Authentic product marketing validation failed: ${validation.violations.join(" ")}`
    );
    this.name = "AuthenticProductMixValidationError";
    this.validation = validation;
  }
}

/**
 * Target at least 2 of the 7 regular weekly concepts as authentic product ads
 * when 2+ eligible confirmed active SKUs exist (1 when 1 exists, 0 when 0 exist).
 */
export function computeMinimumAuthenticProductTarget(
  eligibleDistinctSkuCount: number
): number {
  if (eligibleDistinctSkuCount <= 0) return 0;
  return Math.min(2, eligibleDistinctSkuCount);
}

/**
 * Deduplicate confirmed active product photos by SKU, exclude SKUs already
 * covered by overstock slots in this run, and rank non-recently-featured SKUs
 * first to diversify featured products across weekly campaigns.
 */
export function selectEligibleAuthenticProductCandidates(params: {
  photos: Array<{
    id: string;
    name: string;
    description?: string | null;
    sku: string | null;
    role?: string | null;
    active: boolean;
    match_status: string;
  }>;
  recentSkus: Set<string>;
  excludeSkus?: Set<string>;
}): AuthenticProductCandidate[] {
  const exclude = new Set(
    Array.from(params.excludeSkus ?? []).map((s) => s.trim().toUpperCase())
  );
  const recent = new Set(
    Array.from(params.recentSkus).map((s) => s.trim().toUpperCase())
  );

  const bySku = new Map<string, AuthenticProductCandidate>();

  for (const photo of params.photos) {
    if (photo.match_status !== "confirmed" || !photo.active) continue;
    const rawSku = (photo.sku ?? "").trim();
    if (!rawSku) continue;
    const skuKey = rawSku.toUpperCase();
    if (exclude.has(skuKey)) continue;

    const existing = bySku.get(skuKey);
    // Prefer primary role when multiple confirmed active photos share a SKU.
    if (existing && existing.role === "primary" && photo.role !== "primary") {
      continue;
    }

    bySku.set(skuKey, {
      photoId: photo.id,
      sku: rawSku,
      name: photo.name,
      description: photo.description ?? null,
      role: photo.role ?? null,
      recentlyFeatured: recent.has(skuKey),
    });
  }

  return Array.from(bySku.values()).sort((a, b) => {
    if (a.recentlyFeatured !== b.recentlyFeatured) {
      return a.recentlyFeatured ? 1 : -1;
    }
    return a.sku.localeCompare(b.sku);
  });
}

/**
 * Deterministic application-level validation of regular weekly concepts
 * against the authentic product marketing requirement.
 */
export function validateRegularAuthenticProductMix(params: {
  regularPosts: AuthenticProductConceptRow[];
  eligibleCandidates: AuthenticProductCandidate[];
  /** All confirmed active photos by ID (including SKUs also in overstock, for lookup). */
  confirmedActivePhotoSkuById: Map<string, string>;
}): AuthenticProductMixValidation {
  const { regularPosts, eligibleCandidates, confirmedActivePhotoSkuById } =
    params;

  const targetCount = computeMinimumAuthenticProductTarget(
    eligibleCandidates.length
  );

  if (targetCount === 0) {
    return {
      ok: true,
      targetCount: 0,
      actualCount: 0,
      missingCount: 0,
      distinctSkuCount: 0,
      usedSkus: [],
      validIndices: [],
      suggestedNextCandidates: [],
      violations: [],
    };
  }

  const validIndices: number[] = [];
  const usedSkus = new Set<string>();
  const validDistinctIndices: number[] = [];

  for (const post of regularPosts) {
    const isImage = post.content_type.trim().toLowerCase() === "image";
    const linkedPhotoId = post.featured_product_id;
    if (!isImage || !linkedPhotoId) continue;

    const resolvedSku = confirmedActivePhotoSkuById.get(linkedPhotoId);
    if (!resolvedSku) continue;

    const mode =
      post.production_mode ?? post.creative_brief?.production_mode ?? null;
    if (mode !== "protected_product") continue;

    validIndices.push(post.index);
    const skuKey = resolvedSku.trim().toUpperCase();
    if (!usedSkus.has(skuKey)) {
      usedSkus.add(skuKey);
      validDistinctIndices.push(post.index);
    }
  }

  const distinctSkuCount = usedSkus.size;
  const actualCount = validDistinctIndices.length;
  const missingCount = Math.max(0, targetCount - actualCount);

  const suggestedNextCandidates = eligibleCandidates
    .filter((c) => !usedSkus.has(c.sku.trim().toUpperCase()))
    .slice(0, missingCount);

  const violations: string[] = [];
  if (actualCount < targetCount) {
    violations.push(
      `Expected at least ${targetCount} distinct authentic product-focused Image concept(s) backed by confirmed active photographs, but found ${actualCount} (total valid product slots: ${validIndices.length}, distinct SKUs: ${distinctSkuCount}).`
    );
  }

  return {
    ok: violations.length === 0,
    targetCount,
    actualCount,
    missingCount,
    distinctSkuCount,
    usedSkus: Array.from(usedSkus),
    validIndices: validDistinctIndices,
    suggestedNextCandidates,
    violations,
  };
}

/**
 * Choose which non-product regular slots (preferring Image promotional /
 * product-adjacent slots, never replacing Video or Carousel slots unless no
 * Image slots remain) should be upgraded during a corrective pass.
 */
export function pickRegularSlotsForProductReplacement(params: {
  regularPosts: AuthenticProductConceptRow[];
  validProductIndices: number[];
  count: number;
}): number[] {
  const validSet = new Set(params.validProductIndices);
  const candidates = params.regularPosts.filter((p) => !validSet.has(p.index));

  const priority = (post: AuthenticProductConceptRow): number => {
    const type = post.content_type.trim().toLowerCase();
    const cat = post.content_category.trim().toLowerCase();
    if (type === "image" && cat === "promotional") return 1;
    if (type === "image") return 2;
    if (type === "carousel") return 3;
    return 4;
  };

  return candidates
    .sort((a, b) => priority(a) - priority(b) || a.index - b.index)
    .slice(0, params.count)
    .map((p) => p.index);
}
