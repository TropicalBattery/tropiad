/**
 * Controlled UAT-only product photograph allowlist.
 * Does not mutate production product_photos.active flags.
 */

export const PHASE3_CONTROLLED_UAT_PRODUCT_SKUS = [
  "96MP805L",
  "BFCB24X10-OZ-DOT4",
] as const;

/**
 * Overstock Controlled UAT candidate allowlist (visual verification & operator
 * confirmation still required before executing live Overstock UAT).
 * Only active when OVERSTOCK_CONTROLLED_UAT=true locally; never mutates DB.
 */
export const OVERSTOCK_CONTROLLED_UAT_CANDIDATE_SKUS = [
  "96MP810L",
  "96M918L",
] as const;

export type Phase3ControlledUatSku =
  (typeof PHASE3_CONTROLLED_UAT_PRODUCT_SKUS)[number];

export function isOverstockControlledUatEnabled(): boolean {
  if (process.env.NODE_ENV === "production") return false;
  const raw = (process.env.OVERSTOCK_CONTROLLED_UAT ?? "").trim().toLowerCase();
  return raw === "1" || raw === "true" || raw === "yes" || raw === "on";
}

export function isPhase3ControlledUatAllowlistedSku(
  sku: string | null | undefined
): boolean {
  if (!sku) return false;
  const normalized = sku.trim().toUpperCase();
  if (
    PHASE3_CONTROLLED_UAT_PRODUCT_SKUS.some(
      (allowed) => allowed.toUpperCase() === normalized
    )
  ) {
    return true;
  }
  if (
    isOverstockControlledUatEnabled() &&
    OVERSTOCK_CONTROLLED_UAT_CANDIDATE_SKUS.some(
      (allowed) => allowed.toUpperCase() === normalized
    )
  ) {
    return true;
  }
  return false;
}
