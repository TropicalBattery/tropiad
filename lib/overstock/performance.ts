/**
 * Initial read-only Overstock Performance Reporting.
 *
 * Joins existing recommendation snapshots, campaign/post associations (`ads.posts`),
 * Zernio engagement metrics, and read-only `public` inventory/sales tables.
 *
 * Reporting integrity rules:
 *  - Uses comparable measurement periods before and after publication (default 14d).
 *  - Flags potential replenishment / transfers when stock rose despite sales.
 *  - Clearly distinguishes observed inventory/sales movement from proven
 *    campaign-attributable ROI.
 *  - Never writes to `public` schema or ERP.
 */
import { createAdminClient } from "@/lib/supabase/admin";

export const PERFORMANCE_ATTRIBUTION_DISCLAIMER =
  "Observed inventory and sales movement across comparable pre/post windows. Figures reflect observed movement alongside campaign timing and do not claim proven causal marketing attribution or ROI.";

export type OverstockPerformanceRow = {
  postId: string;
  sku: string;
  productName: string;
  platform: string;
  contentType: string;
  publishedAt: string | null;
  pipelineStage: string;
  recommendationId: string | null;
  selectionId: string | null;
  /** Social metrics from Zernio */
  impressions: number | null;
  engagement: number | null;
  clicks: number | null;
  /** Baseline snapshot at recommendation / concept creation */
  baselineAvailableQty: number | null;
  baselineMonthsOfCover: number | null;
  baselineExcessValueJmd: number | null;
  /** Current read-only ERP values */
  currentAvailableQty: number | null;
  currentMonthsOfCover: number | null;
  currentExcessValueJmd: number | null;
  /** Deltas (current - baseline) */
  availableQtyDelta: number | null;
  monthsOfCoverDelta: number | null;
  excessValueDeltaJmd: number | null;
  /** Comparable pre/post sales units (same window length in days) */
  windowDays: number;
  salesUnitsBefore: number | null;
  salesUnitsAfter: number | null;
  velocityBeforePerDay: number | null;
  velocityAfterPerDay: number | null;
  velocityDeltaPct: number | null;
  /** True when stock increased or fell less than post-period sales, indicating replenishment/transfer. */
  replenishmentOrTransferDetected: boolean;
  movementNote: string;
};

export type OverstockPerformanceReport = {
  generatedAt: string;
  windowDays: number;
  disclaimer: string;
  totals: {
    marketedPosts: number;
    publishedPosts: number;
    distinctSkus: number;
    totalImpressions: number;
    totalEngagement: number;
    totalClicks: number;
  };
  rows: OverstockPerformanceRow[];
};

/**
 * Pure computation helper for unit testing comparable pre/post movement and
 * replenishment/transfer detection.
 */
export function computeObservedOverstockMovement(params: {
  baselineAvailableQty: number | null;
  currentAvailableQty: number | null;
  baselineMonthsOfCover: number | null;
  currentMonthsOfCover: number | null;
  baselineExcessValueJmd: number | null;
  currentExcessValueJmd: number | null;
  salesUnitsBefore: number | null;
  salesUnitsAfter: number | null;
  windowDays: number;
}): Pick<
  OverstockPerformanceRow,
  | "availableQtyDelta"
  | "monthsOfCoverDelta"
  | "excessValueDeltaJmd"
  | "velocityBeforePerDay"
  | "velocityAfterPerDay"
  | "velocityDeltaPct"
  | "replenishmentOrTransferDetected"
  | "movementNote"
> {
  const days = Math.max(1, params.windowDays);
  const availableQtyDelta =
    params.baselineAvailableQty != null && params.currentAvailableQty != null
      ? Math.round(params.currentAvailableQty - params.baselineAvailableQty)
      : null;

  const monthsOfCoverDelta =
    params.baselineMonthsOfCover != null && params.currentMonthsOfCover != null
      ? Number((params.currentMonthsOfCover - params.baselineMonthsOfCover).toFixed(1))
      : null;

  const excessValueDeltaJmd =
    params.baselineExcessValueJmd != null && params.currentExcessValueJmd != null
      ? Math.round(params.currentExcessValueJmd - params.baselineExcessValueJmd)
      : null;

  const velocityBeforePerDay =
    params.salesUnitsBefore != null
      ? Number((params.salesUnitsBefore / days).toFixed(2))
      : null;
  const velocityAfterPerDay =
    params.salesUnitsAfter != null
      ? Number((params.salesUnitsAfter / days).toFixed(2))
      : null;

  const velocityDeltaPct =
    velocityBeforePerDay != null &&
    velocityAfterPerDay != null &&
    velocityBeforePerDay > 0
      ? Number(
          (((velocityAfterPerDay - velocityBeforePerDay) / velocityBeforePerDay) * 100).toFixed(1)
        )
      : null;

  // Detect replenishment/transfer: stock increased, OR stock dropped by noticeably less than observed sales
  let replenishmentOrTransferDetected = false;
  if (availableQtyDelta != null) {
    if (availableQtyDelta > 0) {
      replenishmentOrTransferDetected = true;
    } else if (
      params.salesUnitsAfter != null &&
      params.salesUnitsAfter > 0 &&
      -availableQtyDelta < params.salesUnitsAfter * 0.7
    ) {
      replenishmentOrTransferDetected = true;
    }
  }

  let movementNote = "Awaiting publication and post-campaign observation window.";
  if (params.salesUnitsAfter != null && params.salesUnitsBefore != null) {
    if (replenishmentOrTransferDetected) {
      movementNote = `Observed ${params.salesUnitsAfter} units sold post-publish vs ${params.salesUnitsBefore} prior (${days}d window); net stock change indicates replenishment or inter-branch transfer occurred.`;
    } else {
      movementNote = `Observed ${params.salesUnitsAfter} units sold post-publish vs ${params.salesUnitsBefore} prior (${days}d comparable window). Observed movement only — not causal ROI.`;
    }
  } else if (availableQtyDelta != null) {
    movementNote =
      availableQtyDelta < 0
        ? `Available stock decreased by ${Math.abs(availableQtyDelta)} units since baseline snapshot.`
        : availableQtyDelta > 0
          ? `Available stock increased by ${availableQtyDelta} units since baseline (replenishment/transfer likely).`
          : "Available stock unchanged since baseline snapshot.";
  }

  return {
    availableQtyDelta,
    monthsOfCoverDelta,
    excessValueDeltaJmd,
    velocityBeforePerDay,
    velocityAfterPerDay,
    velocityDeltaPct,
    replenishmentOrTransferDetected,
    movementNote,
  };
}

function readNum(obj: Record<string, unknown> | null, key: string): number | null {
  if (!obj) return null;
  const v = obj[key];
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string" && v.trim() !== "") {
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

/**
 * Load read-only Overstock Performance report for a company.
 */
export async function buildOverstockPerformanceReport(
  companyId: string,
  windowDays = 14
): Promise<OverstockPerformanceReport> {
  const admin = createAdminClient();
  const generatedAt = new Date().toISOString();

  // Load posts linked to overstock (backward-compatible pre- and post-migration)
  let postRows: Array<Record<string, unknown>> = [];
  const fullQuery = await admin
    .from("posts")
    .select(
      "id, platform, content_type, pipeline_stage, published_at, impressions, engagement, clicks, featured_product_id, overstock_recommendation_id, overstock_selection_id, overstock_sku, overstock_inventory_snapshot"
    )
    .eq("company_id", companyId)
    .or(
      "overstock_recommendation_id.not.is.null,overstock_selection_id.not.is.null,overstock_sku.not.is.null"
    )
    .order("created_at", { ascending: false })
    .limit(50);

  if (
    fullQuery.error &&
    /overstock_selection_id|overstock_sku|overstock_inventory_snapshot/i.test(
      fullQuery.error.message
    )
  ) {
    const legacy = await admin
      .from("posts")
      .select(
        "id, platform, content_type, pipeline_stage, published_at, impressions, engagement, clicks, featured_product_id, overstock_recommendation_id"
      )
      .eq("company_id", companyId)
      .not("overstock_recommendation_id", "is", null)
      .order("created_at", { ascending: false })
      .limit(50);
    postRows = (legacy.data ?? []) as Array<Record<string, unknown>>;
  } else if (!fullQuery.error) {
    postRows = (fullQuery.data ?? []) as Array<Record<string, unknown>>;
  }

  // Load linked recommendation snapshots
  const recIds = Array.from(
    new Set(
      postRows
        .map((p) => p.overstock_recommendation_id)
        .filter((v): v is string => typeof v === "string" && v.length > 0)
    )
  );
  const recById = new Map<
    string,
    { skus: string[]; snapshot: Record<string, unknown> | null }
  >();
  if (recIds.length > 0) {
    const { data: recs } = await admin
      .from("overstock_selections")
      .select("id, skus, inventory_snapshot")
      .in("id", recIds);
    for (const r of recs ?? []) {
      recById.set(r.id, {
        skus: Array.isArray(r.skus) ? r.skus : [],
        snapshot:
          r.inventory_snapshot &&
          typeof r.inventory_snapshot === "object" &&
          !Array.isArray(r.inventory_snapshot)
            ? (r.inventory_snapshot as Record<string, unknown>)
            : null,
      });
    }
  }

  // Resolve SKUs and load current ERP snapshots in batch
  const skuList = new Set<string>();
  const resolvedEntries = postRows.map((p) => {
    const recId =
      typeof p.overstock_recommendation_id === "string"
        ? p.overstock_recommendation_id
        : null;
    const rec = recId ? recById.get(recId) : undefined;
    const postSnap =
      p.overstock_inventory_snapshot &&
      typeof p.overstock_inventory_snapshot === "object" &&
      !Array.isArray(p.overstock_inventory_snapshot)
        ? (p.overstock_inventory_snapshot as Record<string, unknown>)
        : null;
    const snap = postSnap ?? rec?.snapshot ?? null;
    const sku =
      (typeof p.overstock_sku === "string" && p.overstock_sku.trim()) ||
      (typeof snap?.sku === "string" && snap.sku.trim()) ||
      rec?.skus[0] ||
      "";
    if (sku) skuList.add(sku);
    return { post: p, recId, snap, sku };
  });

  const skus = Array.from(skuList);
  const currentInvBySku = new Map<
    string,
    { qtyAvail: number; stockPos: number; name: string }
  >();
  const currentCostBySku = new Map<
    string,
    { annualDemand: number; unitCost: number }
  >();

  if (skus.length > 0) {
    const pub = admin.schema("public");
    const [prodRes, invRes, costRes] = await Promise.all([
      pub
        .from("products")
        .select("sku, name")
        .eq("tenant_id", "tropical-battery")
        .in("sku", skus),
      pub
        .from("mv_inventory_aggregates_by_sku")
        .select(
          "sku, quantity_available, quantity_in_transit, quantity_in_bond, quantity_at_port, quantity_in_clearing"
        )
        .eq("tenant_id", "tropical-battery")
        .in("sku", skus),
      pub
        .from("item_costing")
        .select("sku, annual_demand_units, current_cost_local, source_updated_at")
        .eq("tenant_id", "tropical-battery")
        .in("sku", skus)
        .order("source_updated_at", { ascending: false }),
    ]);

    const nameBySku = new Map<string, string>();
    for (const r of (prodRes.data ?? []) as Array<{ sku: string | null; name: string | null }>) {
      if (r.sku) nameBySku.set(r.sku, r.name ?? "");
    }
    for (const r of (invRes.data ?? []) as Array<Record<string, unknown>>) {
      const s = typeof r.sku === "string" ? r.sku : null;
      if (!s) continue;
      const avail = Number(r.quantity_available ?? 0) || 0;
      const pipe =
        (Number(r.quantity_in_transit ?? 0) || 0) +
        (Number(r.quantity_in_bond ?? 0) || 0) +
        (Number(r.quantity_at_port ?? 0) || 0) +
        (Number(r.quantity_in_clearing ?? 0) || 0);
      currentInvBySku.set(s, {
        qtyAvail: avail,
        stockPos: avail + pipe,
        name: nameBySku.get(s) ?? "",
      });
    }
    for (const r of (costRes.data ?? []) as Array<Record<string, unknown>>) {
      const s = typeof r.sku === "string" ? r.sku : null;
      if (!s || currentCostBySku.has(s)) continue;
      currentCostBySku.set(s, {
        annualDemand: Number(r.annual_demand_units ?? 0) || 0,
        unitCost: Number(r.current_cost_local ?? 0) || 0,
      });
    }
  }

  const rows: OverstockPerformanceRow[] = [];
  for (const entry of resolvedEntries) {
    const { post, recId, snap, sku } = entry;
    if (!sku) continue;

    const curInv = currentInvBySku.get(sku);
    const curCost = currentCostBySku.get(sku);
    const avgMonthly =
      curCost && curCost.annualDemand > 0 ? curCost.annualDemand / 12 : null;
    const currentMonthsOfCover =
      curInv && avgMonthly ? Number((curInv.stockPos / avgMonthly).toFixed(1)) : null;
    const currentExcessUnits =
      curInv && avgMonthly ? Math.max(0, curInv.stockPos - avgMonthly * 6) : null;
    const currentExcessValueJmd =
      currentExcessUnits != null && curCost && curCost.unitCost > 0
        ? Math.round(currentExcessUnits * curCost.unitCost)
        : null;

    const baselineAvailableQty = readNum(snap, "quantity_available");
    const baselineMonthsOfCover = readNum(snap, "months_of_cover");
    const baselineExcessValueJmd = readNum(snap, "excess_value_local");

    const publishedAt =
      typeof post.published_at === "string" ? post.published_at : null;

    // Optional comparable pre/post sales units lookup for published posts
    let salesUnitsBefore: number | null = null;
    let salesUnitsAfter: number | null = null;
    if (publishedAt) {
      const pubDate = new Date(publishedAt);
      if (!Number.isNaN(pubDate.getTime())) {
        const beforeStart = new Date(
          pubDate.getTime() - windowDays * 24 * 60 * 60 * 1000
        )
          .toISOString()
          .slice(0, 10);
        const pubIsoDate = pubDate.toISOString().slice(0, 10);
        const afterEnd = new Date(
          Math.min(
            Date.now(),
            pubDate.getTime() + windowDays * 24 * 60 * 60 * 1000
          )
        )
          .toISOString()
          .slice(0, 10);

        try {
          const pubSchema = admin.schema("public") as unknown as {
            from: (t: string) => {
              select: (c: string) => {
                eq: (c: string, v: string) => {
                  eq: (c: string, v: string) => {
                    gte: (c: string, v: string) => {
                      lte: (c: string, v: string) => Promise<{
                        data: Array<{ transaction_date?: string; quantity?: number | string }> | null;
                      }>;
                    };
                  };
                };
              };
            };
          };
          const txRes = await pubSchema
            .from("sales_transactions")
            .select("transaction_date, quantity")
            .eq("tenant_id", "tropical-battery")
            .eq("sku", sku)
            .gte("transaction_date", beforeStart)
            .lte("transaction_date", afterEnd);

          let beforeSum = 0;
          let afterSum = 0;
          for (const tx of txRes.data ?? []) {
            const qty = Math.abs(Number(tx.quantity ?? 0) || 0);
            const dt = String(tx.transaction_date ?? "").slice(0, 10);
            if (dt < pubIsoDate) beforeSum += qty;
            else afterSum += qty;
          }
          salesUnitsBefore = Math.round(beforeSum);
          salesUnitsAfter = Math.round(afterSum);
        } catch {
          // Leave null if sales_transactions unavailable
        }
      }
    }

    const movement = computeObservedOverstockMovement({
      baselineAvailableQty,
      currentAvailableQty: curInv?.qtyAvail ?? null,
      baselineMonthsOfCover,
      currentMonthsOfCover,
      baselineExcessValueJmd,
      currentExcessValueJmd,
      salesUnitsBefore,
      salesUnitsAfter,
      windowDays,
    });

    rows.push({
      postId: String(post.id),
      sku,
      productName:
        (typeof snap?.product_name === "string" && snap.product_name) ||
        curInv?.name ||
        sku,
      platform: String(post.platform ?? ""),
      contentType: String(post.content_type ?? "Image"),
      publishedAt,
      pipelineStage: String(post.pipeline_stage ?? "ideation"),
      recommendationId: recId,
      selectionId:
        typeof post.overstock_selection_id === "string"
          ? post.overstock_selection_id
          : null,
      impressions:
        typeof post.impressions === "number" ? post.impressions : null,
      engagement:
        typeof post.engagement === "number" ? post.engagement : null,
      clicks: typeof post.clicks === "number" ? post.clicks : null,
      baselineAvailableQty,
      baselineMonthsOfCover,
      baselineExcessValueJmd,
      currentAvailableQty: curInv?.qtyAvail ?? null,
      currentMonthsOfCover,
      currentExcessValueJmd,
      windowDays,
      salesUnitsBefore,
      salesUnitsAfter,
      ...movement,
    });
  }

  return {
    generatedAt,
    windowDays,
    disclaimer: PERFORMANCE_ATTRIBUTION_DISCLAIMER,
    totals: {
      marketedPosts: rows.length,
      publishedPosts: rows.filter((r) => Boolean(r.publishedAt)).length,
      distinctSkus: new Set(rows.map((r) => r.sku)).size,
      totalImpressions: rows.reduce((s, r) => s + (r.impressions ?? 0), 0),
      totalEngagement: rows.reduce((s, r) => s + (r.engagement ?? 0), 0),
      totalClicks: rows.reduce((s, r) => s + (r.clicks ?? 0), 0),
    },
    rows,
  };
}
