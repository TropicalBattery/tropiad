import { createAdminClient } from "@/lib/supabase/admin";
import type { Promotion } from "@/lib/supabase/types";

const UAT_PROMO_DATE_FLOOR = "2099-01-01";

/**
 * Load promotions for a company from `ads.promotions` strictly scoped to either
 * production (`includeUat = false`, default) or isolated controlled UAT
 * (`includeUat = true`).
 *
 * Pre-migration fallback (when `is_uat` column does not exist yet): isolates
 * UAT promotions by the `2099-01-01` date floor enforced by `promotions_uat_dates_check`.
 */
export async function loadCompanyPromotions(
  companyId: string,
  options?: { includeUat?: boolean }
): Promise<Promotion[]> {
  const includeUat = Boolean(options?.includeUat);
  const admin = createAdminClient();
  const { data, error } = await admin
    .from("promotions")
    .select("*")
    .eq("company_id", companyId)
    .order("start_date", { ascending: false });

  if (error) {
    console.warn(`[promotions] Failed to load promotions: ${error.message}`);
    return [];
  }

  const rows = (data ?? []) as Promotion[];
  return rows.filter((row) => {
    const rowIsUat =
      typeof row.is_uat === "boolean"
        ? row.is_uat
        : row.start_date >= UAT_PROMO_DATE_FLOOR;
    return rowIsUat === includeUat;
  });
}
