/**
 * Configurable defaults and constants for Overstock & Promotions integration.
 *
 * Defaults can be overridden via `ads.platform_settings` keys or environment
 * variables without requiring schema migrations.
 */
import { createAdminClient } from "@/lib/supabase/admin";

export const DEFAULT_RECOMMENDATION_VALIDITY_DAYS = 7;
export const DEFAULT_REPEAT_CAMPAIGN_COOLDOWN_DAYS = 14;
export const DEFAULT_MAX_WEEKLY_OVERSTOCK_CONCEPTS = 3;
export const DEFAULT_INVENTORY_MAX_STALE_HOURS = 36;
export const DEFAULT_STALE_CLAIM_MINUTES = 30;
export const DEFAULT_SELECTION_PRIORITY = 100;

/**
 * Distinct source_type for isolated controlled UAT selections.
 * Guarantees currently deployed production workers (which filter
 * `source_type = 'manual_queue'`) can never consume UAT selections.
 */
export const OVERSTOCK_SOURCE_TYPE_MANUAL_QUEUE = "manual_queue";
export const OVERSTOCK_SOURCE_TYPE_SCORE = "overstock_score";
export const OVERSTOCK_SOURCE_TYPE_UAT_QUEUE = "uat_queue";
export const OVERSTOCK_SOURCE_TYPE_UAT_SCORE = "uat_overstock_score";

export type OverstockPolicyConfig = {
  recommendationValidityDays: number;
  repeatCooldownDays: number;
  maxWeeklyOverstockConcepts: number;
  inventoryMaxStaleHours: number;
  staleClaimMinutes: number;
};

export const DEFAULT_OVERSTOCK_POLICY: OverstockPolicyConfig = {
  recommendationValidityDays: DEFAULT_RECOMMENDATION_VALIDITY_DAYS,
  repeatCooldownDays: DEFAULT_REPEAT_CAMPAIGN_COOLDOWN_DAYS,
  maxWeeklyOverstockConcepts: DEFAULT_MAX_WEEKLY_OVERSTOCK_CONCEPTS,
  inventoryMaxStaleHours: DEFAULT_INVENTORY_MAX_STALE_HOURS,
  staleClaimMinutes: DEFAULT_STALE_CLAIM_MINUTES,
};

/** Controlled UAT candidates identified from live inventory + photo audit. */
export const OVERSTOCK_UAT_CANDIDATES = [
  {
    label: "Candidate A",
    sku: "96MP810L",
    productName: "ECONO 12V Battery (27750R-L / 27850L)",
    photoId: "c2f4431b-2b00-441c-913b-0e51f5631329",
  },
  {
    label: "Candidate B",
    sku: "96M918L",
    productName: "DIN-66 12V Battery (49-60-850 CCA-850)",
    photoId: "ff7caa12-8d0c-4d63-8380-38d62c9d011a",
  },
] as const;

export function isOverstockUatCandidatePhoto(photoId: string): {
  label: string;
  sku: string;
  productName: string;
  photoId: string;
} | null {
  const hit = OVERSTOCK_UAT_CANDIDATES.find((c) => c.photoId === photoId);
  return hit ? { ...hit } : null;
}

function parsePositiveInt(
  value: unknown,
  fallback: number,
  min = 1,
  max = 365
): number {
  const num = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(num)) return fallback;
  const rounded = Math.round(num);
  if (rounded < min || rounded > max) return fallback;
  return rounded;
}

export function computeExpiryIso(
  fromIso: string | Date,
  validityDays = DEFAULT_RECOMMENDATION_VALIDITY_DAYS
): string {
  const base = fromIso instanceof Date ? fromIso : new Date(fromIso);
  const ms = Number.isNaN(base.getTime()) ? Date.now() : base.getTime();
  return new Date(ms + validityDays * 24 * 60 * 60 * 1000).toISOString();
}

export function isIsoExpired(
  expiresAt: string | null | undefined,
  createdAt: string | null | undefined,
  validityDays = DEFAULT_RECOMMENDATION_VALIDITY_DAYS,
  now = new Date()
): boolean {
  if (expiresAt) {
    const parsed = Date.parse(expiresAt);
    if (!Number.isNaN(parsed)) {
      return parsed <= now.getTime();
    }
  }
  if (createdAt) {
    const createdMs = Date.parse(createdAt);
    if (!Number.isNaN(createdMs)) {
      const fallbackDeadline = createdMs + validityDays * 24 * 60 * 60 * 1000;
      return fallbackDeadline <= now.getTime();
    }
  }
  return false;
}

/**
 * Load configurable overstock policy from `ads.platform_settings` (with safe
 * fallback to defaults if unavailable or unset).
 */
export async function loadOverstockPolicyConfig(): Promise<OverstockPolicyConfig> {
  try {
    const admin = createAdminClient();
    const { data, error } = await admin
      .from("platform_settings")
      .select("key, value")
      .in("key", [
        "overstock_recommendation_validity_days",
        "overstock_repeat_cooldown_days",
        "overstock_max_weekly_concepts",
        "overstock_inventory_max_stale_hours",
        "overstock_stale_claim_minutes",
      ]);

    if (error || !data) {
      return { ...DEFAULT_OVERSTOCK_POLICY };
    }

    const byKey = new Map<string, string>();
    for (const row of data) {
      if (row.value != null) {
        byKey.set(row.key, row.value);
      }
    }

    return {
      recommendationValidityDays: parsePositiveInt(
        byKey.get("overstock_recommendation_validity_days") ??
          process.env.OVERSTOCK_RECOMMENDATION_VALIDITY_DAYS,
        DEFAULT_RECOMMENDATION_VALIDITY_DAYS,
        1,
        90
      ),
      repeatCooldownDays: parsePositiveInt(
        byKey.get("overstock_repeat_cooldown_days") ??
          process.env.OVERSTOCK_REPEAT_COOLDOWN_DAYS,
        DEFAULT_REPEAT_CAMPAIGN_COOLDOWN_DAYS,
        1,
        180
      ),
      maxWeeklyOverstockConcepts: parsePositiveInt(
        byKey.get("overstock_max_weekly_concepts") ??
          process.env.OVERSTOCK_MAX_WEEKLY_CONCEPTS,
        DEFAULT_MAX_WEEKLY_OVERSTOCK_CONCEPTS,
        0,
        10
      ),
      inventoryMaxStaleHours: parsePositiveInt(
        byKey.get("overstock_inventory_max_stale_hours") ??
          process.env.OVERSTOCK_INVENTORY_MAX_STALE_HOURS,
        DEFAULT_INVENTORY_MAX_STALE_HOURS,
        1,
        168
      ),
      staleClaimMinutes: parsePositiveInt(
        byKey.get("overstock_stale_claim_minutes"),
        DEFAULT_STALE_CLAIM_MINUTES,
        5,
        240
      ),
    };
  } catch {
    return { ...DEFAULT_OVERSTOCK_POLICY };
  }
}
