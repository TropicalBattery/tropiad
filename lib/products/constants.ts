export const PRODUCT_ORIGINALS_PREFIXES = [
  "tropical-battery/products/originals/batteries/",
  "tropical-battery/products/originals/other-products/",
] as const;

/** Dashboard / future product photograph uploads (not part of the bank sync folders). */
export const PRODUCT_UPLOADS_PREFIX =
  "tropical-battery/products/originals/uploads/" as const;

export const PRODUCT_OPTIMIZED_PREFIX =
  "tropical-battery/products/optimized/" as const;

export const PRODUCT_THUMBNAIL_PREFIX =
  "tropical-battery/products/thumbnails/" as const;

export const PRODUCT_ASSETS_BUCKET = "brand-assets" as const;

export const OVERSTOCK_TENANT_ID = "tropical-battery" as const;

export const DEFAULT_SYNC_BATCH_SIZE = 5;

/** Long-edge max for optimized derivatives (preserves aspect). */
export const OPTIMIZED_MAX_EDGE = 2048;

export const THUMBNAIL_MAX_EDGE = 400;

export const PRODUCT_PHOTO_ROLES = ["primary", "alternate", "detail"] as const;
export type ProductPhotoRole = (typeof PRODUCT_PHOTO_ROLES)[number];

export const MATCH_STATUSES = [
  "unmatched",
  "ambiguous",
  "suggested",
  "confirmed",
  "rejected",
] as const;
export type MatchStatus = (typeof MATCH_STATUSES)[number];

export const PROCESSING_STATUSES = [
  "pending",
  "processing",
  "ready",
  "error",
] as const;
export type ProcessingStatus = (typeof PROCESSING_STATUSES)[number];
