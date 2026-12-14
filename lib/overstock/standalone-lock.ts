import { createHash } from "crypto";

import { OVERSTOCK_SOURCE_TYPE_SCORE } from "@/lib/overstock/config";

/** Marker stored on the durable SKU lock row. Never copied onto the post. */
export const STANDALONE_GENERATE_LOCK_REASON = "standalone_generate_ad_now";

/**
 * Deterministic UUID used as ads.overstock_selections.id for a company+SKU
 * standalone advertisement lock. Primary-key uniqueness is the cross-instance
 * concurrency guard and does not require a migration.
 */
export function standaloneGenerateLockId(
  companyId: string,
  sku: string
): string {
  const hash = createHash("sha1")
    .update(
      `tropiad:standalone-generate-ad:${companyId.trim().toLowerCase()}:${sku
        .trim()
        .toUpperCase()}`
    )
    .digest();
  hash[6] = (hash[6] & 0x0f) | 0x50;
  hash[8] = (hash[8] & 0x3f) | 0x80;
  const hex = hash.subarray(0, 16).toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

export function isStandaloneGenerateLock(params: {
  id: string;
  companyId: string;
  skus: string[];
  selectionReason?: string | null;
}): boolean {
  if (params.selectionReason === STANDALONE_GENERATE_LOCK_REASON) {
    return true;
  }
  const sku = params.skus[0];
  if (!sku) return false;
  return params.id === standaloneGenerateLockId(params.companyId, sku);
}

export const STANDALONE_LOCK_SOURCE_TYPE = OVERSTOCK_SOURCE_TYPE_SCORE;

export type StandaloneLockRow = {
  id: string;
  status: string;
  claimed_at: string | null;
  selection_reason?: string | null;
  skus: string[];
};
