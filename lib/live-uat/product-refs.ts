import {
  LIVE_UAT_PRODUCT_REFS,
} from "@/lib/live-uat/constants";

const ALLOWED_IDS = new Set<string>(
  Object.values(LIVE_UAT_PRODUCT_REFS).map((ref) => ref.id)
);

export function isLiveUatAllowlistedProductId(id: string | null | undefined): boolean {
  return typeof id === "string" && ALLOWED_IDS.has(id);
}

export function listLiveUatProductRefs() {
  return LIVE_UAT_PRODUCT_REFS;
}

/**
 * Map Claude brief SKU / scenario hints onto allowlisted verified photo IDs
 * without requiring those associations to be active in production inventory.
 */
export function resolveLiveUatFeaturedProductId(params: {
  featuredProductId?: string | null;
  featuredSku?: string | null;
  productionMode?: string | null;
  creativeStyle?: string | null;
  backgroundDescription?: string | null;
}): string | null {
  if (
    params.featuredProductId &&
    isLiveUatAllowlistedProductId(params.featuredProductId)
  ) {
    return params.featuredProductId;
  }

  const sku = (params.featuredSku ?? "").toUpperCase();
  if (
    sku.includes("96MP805L") ||
    sku.includes("ECONO") ||
    sku.includes("ECON-") ||
    sku.startsWith("ECON")
  ) {
    return LIVE_UAT_PRODUCT_REFS.battery.id;
  }
  if (sku.includes("DOT4") || sku.includes("BFCB") || sku.includes("BRAKE")) {
    return LIVE_UAT_PRODUCT_REFS.fluid.id;
  }

  // Do not invent a featured product merely because production_mode is protected.
  // Claude must supply featured_product_sku (or an explicit id) for SKU promotions.
  void params.productionMode;
  void params.creativeStyle;
  void params.backgroundDescription;
  return null;
}
