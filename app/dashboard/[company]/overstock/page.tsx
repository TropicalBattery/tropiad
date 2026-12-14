import { redirect } from "next/navigation";

import { ClientLayout } from "@/components/layout/ClientLayout";
import {
  ClientOverstockView,
  type OverstockDashboardEnrichment,
} from "@/components/client/ClientOverstockView";
import { canAccessOperatorTools } from "@/lib/auth/roles";
import { getCompanyPageContext } from "@/lib/data/company-page";
import { filterVisibleContentRuns } from "@/lib/live-uat/isolation";
import {
  getActiveControlledUatWeekStart,
  isPhase3ControlledUatEnabled,
} from "@/lib/phase3-uat/controlled";
import {
  resolveCampaignStartEligibility,
  resolveCampaignStartWeek,
} from "@/lib/utils/campaign-start";
import { loadOverstockPolicyConfig } from "@/lib/overstock/config";
import {
  buildOverstockPerformanceReport,
  PERFORMANCE_ATTRIBUTION_DISCLAIMER,
  type OverstockPerformanceReport,
} from "@/lib/overstock/performance";
import {
  buildQueueReconciliationReport,
  listQueuedOverstockSelections,
  type QueueSelectionRecord,
} from "@/lib/overstock/queue";
import {
  evaluateMarketingReadiness,
  isInventorySyncStale,
  type MarketingReadinessResult,
} from "@/lib/overstock/readiness";
import { selectReadyForMarketingProducts } from "@/lib/overstock/ready-marketing";
import { standaloneGenerateLockId } from "@/lib/overstock/standalone-lock";
import { getStandaloneAdMaxExpenditureUsd } from "@/lib/overstock/generate-ad-now-budget";
import { scoreOverstockCandidates } from "@/lib/overstock/score";
import {
  buildOverstockCampaignTracker,
  partitionOverstockTrackerEntries,
  type TrackerPostInput,
  type TrackerSelectionInput,
} from "@/lib/overstock/tracker";
import { getLastInventorySyncTimestamp } from "@/lib/overstock/validation";
import { enrichPhotosWithLiveOverstock } from "@/lib/products/overstock-review";
import type { MinimalPhotoRecord } from "@/lib/products/photo-readiness";
import { coordinatePromotionsWithOverstock } from "@/lib/promotions/coordination";
import { loadCompanyPromotions } from "@/lib/promotions/server";
import {
  getLatestRecommendations,
  getOverstockItems,
  getOverstockScoringCandidates,
  getQueuedSelection,
  type OverstockItem,
  type OverstockRecommendation,
  type QueuedOverstockSelection,
} from "@/lib/queries/overstock";
import { createAdminClient } from "@/lib/supabase/server";
import type { ProductPhoto } from "@/lib/supabase/types";
import { getJamaicaWeekStartIso } from "@/lib/utils/dashboard";

type PageProps = {
  params: { company: string };
  searchParams?: { tab?: string };
};

export const dynamic = "force-dynamic";

const EMPTY_PERFORMANCE_REPORT: OverstockPerformanceReport = {
  generatedAt: new Date().toISOString(),
  windowDays: 14,
  disclaimer: PERFORMANCE_ATTRIBUTION_DISCLAIMER,
  totals: {
    marketedPosts: 0,
    publishedPosts: 0,
    distinctSkus: 0,
    totalImpressions: 0,
    totalEngagement: 0,
    totalClicks: 0,
  },
  rows: [],
};

export default async function ClientOverstockPage({
  params,
  searchParams,
}: PageProps) {
  const { sessionUser, company, pendingApprovalCount } =
    await getCompanyPageContext(params.company);

  if (!canAccessOperatorTools(sessionUser.role)) {
    redirect(`/dashboard/${params.company}`);
  }

  const admin = createAdminClient();

  let items: OverstockItem[] = [];
  let loadError: string | null = null;
  let queued: QueuedOverstockSelection | null = null;
  let recommendations: OverstockRecommendation[] = [];

  try {
    const [overstockItems, queuedSelection, latestRecommendations] =
      await Promise.all([
        getOverstockItems(),
        getQueuedSelection(),
        getLatestRecommendations(company.id),
      ]);
    items = overstockItems;
    queued = queuedSelection;
    recommendations = latestRecommendations;
  } catch (error) {
    loadError =
      error instanceof Error
        ? error.message
        : "Failed to load overstock data.";
    try {
      queued = await getQueuedSelection();
    } catch {
      // Keep queued null if ads read also fails.
    }
    try {
      recommendations = await getLatestRecommendations(company.id);
    } catch {
      // Keep recommendations empty if ads read fails.
    }
  }

  const [
    recentRunsRes,
    allQueuedSelections,
    lifecycleSelectionsRes,
    lastSyncAt,
    policy,
    brandConfigRes,
    promotions,
    photosRes,
    overstockPostsRes,
    performanceReport,
  ] = await Promise.all([
    admin
      .from("content_runs")
      .select("id, week_start, status, trend_brief")
      .eq("company_id", company.id)
      .order("week_start", { ascending: false })
      .limit(20),
    listQueuedOverstockSelections(company.id, {
      includeUat: false,
    }).catch(() => [] as QueueSelectionRecord[]),
    admin
      .from("overstock_selections")
      .select(
        "id, skus, post_count, status, source_type, priority, opportunity_score, source_recommendation_id, claimed_by_run_id, consumed_by_run_id, inventory_snapshot, created_at, created_by_email"
      )
      .eq("company_id", company.id)
      .in("status", [
        "queued",
        "claimed",
        "consumed",
        "cancelled",
        "expired",
        "disqualified",
        "superseded",
      ])
      .order("created_at", { ascending: false })
      .limit(60),
    getLastInventorySyncTimestamp().catch(() => null),
    loadOverstockPolicyConfig(),
    admin
      .from("brand_configs")
      .select("active_platforms")
      .eq("company_id", company.id)
      .maybeSingle(),
    loadCompanyPromotions(company.id).catch(() => []),
    admin.from("product_photos").select("*").eq("company_id", company.id),
    admin
      .from("posts")
      .select(
        "id, run_id, concept, pipeline_stage, gate1_status, gate2_status, overstock_recommendation_id, overstock_selection_id, overstock_sku, overstock_inventory_snapshot, featured_product_id, offer_validation_status, offer_validation_reason, scheduled_at, published_at, archived_at, created_at"
      )
      .eq("company_id", company.id)
      .or("overstock_sku.not.is.null,overstock_recommendation_id.not.is.null")
      .order("created_at", { ascending: false })
      .limit(80),
    buildOverstockPerformanceReport(company.id, 14).catch(
      () => EMPTY_PERFORMANCE_REPORT
    ),
  ]);

  const visibleRuns = filterVisibleContentRuns(recentRunsRes.data ?? [], {
    showControlledUat: false,
  });
  const { calendarWeekStart: startCalendarWeek, targetWeek: campaignStartWeek } =
    resolveCampaignStartWeek({
      controlledUatEnabled: isPhase3ControlledUatEnabled(),
      uatWeekStart: getActiveControlledUatWeekStart(),
    });
  const campaignStart = resolveCampaignStartEligibility({
    calendarWeekStart: startCalendarWeek,
    targetWeek: campaignStartWeek,
    // Local controlled UAT must see the isolated UAT run so start eligibility
    // matches createWeeklyRun. Production isolation still hides 2099 weeks.
    runs: isPhase3ControlledUatEnabled()
      ? (recentRunsRes.data ?? [])
      : visibleRuns,
  });
  const currentRunStatus = campaignStart.currentWeekRun?.status ?? null;
  const runWeekById: Record<string, string> = {};
  for (const run of visibleRuns) {
    runWeekById[run.id] = run.week_start;
  }

  const currentActiveRun =
    visibleRuns.find(
      (r) =>
        ["gate1_pending", "producing", "gate2_pending", "complete"].includes(
          r.status
        ) && Boolean(r.trend_brief)
    ) ?? null;

  const photos = (photosRes.data ?? []) as ProductPhoto[];
  const enrichedPhotoBundle = await enrichPhotosWithLiveOverstock(
    company.id,
    photos
  );
  const photoConfirmRequiredCount = enrichedPhotoBundle.overstockPriorityCount;

  const photoBySku = new Map<
    string,
    {
      photoUrl: string | null;
      confirmedActive: boolean;
      hasSuggestedPhoto: boolean;
    }
  >();
  for (const photo of photos) {
    const keys = [photo.sku, photo.suggested_sku]
      .filter((v): v is string => Boolean(v && v.trim()))
      .map((v) => v.trim().toUpperCase());
    for (const key of keys) {
      const existing = photoBySku.get(key) ?? {
        photoUrl: null,
        confirmedActive: false,
        hasSuggestedPhoto: false,
      };
      const url = photo.thumbnail_url || photo.optimized_url || photo.photo_url;
      if (photo.match_status === "confirmed" && photo.active) {
        existing.confirmedActive = true;
        existing.photoUrl = url;
      } else if (
        photo.match_status === "suggested" ||
        photo.match_status === "ambiguous"
      ) {
        existing.hasSuggestedPhoto = true;
        if (!existing.photoUrl) existing.photoUrl = url;
      }
      photoBySku.set(key, existing);
    }
  }

  const campaignQueueSelections = allQueuedSelections.filter((selection) => {
    const sku = selection.skus[0];
    if (!sku) return true;
    return selection.id !== standaloneGenerateLockId(company.id, sku);
  });
  const queuedSkuSet = new Set(
    campaignQueueSelections.flatMap((s) =>
      s.skus.map((sku: string) => sku.trim().toUpperCase())
    )
  );
  const allOverstockPosts = (overstockPostsRes.data ?? []) as Array<
    TrackerPostInput & {
      concept?: string | null;
      offer_validation_status?: string | null;
      offer_validation_reason?: string | null;
    }
  >;
  const activePosts = allOverstockPosts.filter(
    (p) =>
      !p.archived_at &&
      p.pipeline_stage !== "rejected" &&
      p.gate1_status !== "rejected" &&
      p.gate2_status !== "rejected"
  );
  const activeCampaignSkuSet = new Set<string>();
  const activePostBySku: Record<
    string,
    { id: string; stage: string; validationStatus: string | null }
  > = {};
  for (const p of activePosts) {
    const skuKey = (p.overstock_sku ?? "").trim().toUpperCase();
    if (skuKey) {
      activeCampaignSkuSet.add(skuKey);
      if (!activePostBySku[skuKey]) {
        activePostBySku[skuKey] = {
          id: p.id,
          stage: p.pipeline_stage,
          validationStatus: p.offer_validation_status ?? null,
        };
      }
    }
  }

  const currentRunOverstockPosts = currentActiveRun
    ? activePosts.filter((p) => p.run_id === currentActiveRun.id)
    : [];
  const currentRunOverstockSkus = new Set(
    currentRunOverstockPosts
      .map((p) => (p.overstock_sku ?? "").trim().toUpperCase())
      .filter(Boolean)
  );
  const currentCampaign = currentActiveRun
    ? {
        runId: currentActiveRun.id,
        weekStart: currentActiveRun.week_start,
        status: currentActiveRun.status,
        existingOverstockCount: currentRunOverstockPosts.length,
        maxWeeklyOverstockConcepts: policy.maxWeeklyOverstockConcepts,
        remainingSlots: Math.max(
          0,
          policy.maxWeeklyOverstockConcepts - currentRunOverstockPosts.length
        ),
        existingSkus: Array.from(currentRunOverstockSkus),
      }
    : null;

  const recSku = (r: OverstockRecommendation) =>
    (r.skus[0] ?? "").trim().toUpperCase();

  const allRelevantSkus = Array.from(
    new Set([
      ...items.map((i) => i.sku.trim().toUpperCase()),
      ...recommendations.map(recSku).filter(Boolean),
    ])
  );
  const todayIso = new Date().toISOString().slice(0, 10);
  const promoCoordination = coordinatePromotionsWithOverstock({
    promotions,
    overstockSkus: allRelevantSkus,
    referenceDateIso: todayIso,
    allowLegacyActive: true,
  });

  const itemBySku = new Map(
    items.map((item) => [item.sku.trim().toUpperCase(), item])
  );

  const productNameBySku: Record<string, string> = {};
  for (const item of items) {
    productNameBySku[item.sku.trim().toUpperCase()] = item.product_name;
  }
  for (const rec of recommendations) {
    const skuKey = recSku(rec);
    if (skuKey && !productNameBySku[skuKey] && rec.product_name) {
      productNameBySku[skuKey] = rec.product_name;
    }
  }

  const readinessBySku: Record<string, MarketingReadinessResult> = {};
  const photoPreviewBySku: Record<
    string,
    { url: string | null; confirmedActive: boolean; hasSuggested: boolean }
  > = {};
  const promoSummaryBySku: Record<string, string> = {};

  for (const skuKey of allRelevantSkus) {
    const item = itemBySku.get(skuKey);
    const rec = recommendations.find((r) => recSku(r) === skuKey);
    const photoInfo = photoBySku.get(skuKey);
    const coordPromo = promoCoordination.coordinatedBySku[skuKey];

    photoPreviewBySku[skuKey] = {
      url: photoInfo?.photoUrl ?? null,
      confirmedActive: photoInfo?.confirmedActive ?? false,
      hasSuggested: photoInfo?.hasSuggestedPhoto ?? false,
    };
    if (coordPromo) {
      promoSummaryBySku[skuKey] = coordPromo.summary;
    }

    const quantityAvailable = item
      ? item.quantity_available
      : Number(
          (rec?.inventory_snapshot as Record<string, unknown> | null)
            ?.quantity_available ?? 0
        );
    const stockPosition = item
      ? item.stock_position ?? item.quantity_available
      : Number(
          (rec?.inventory_snapshot as Record<string, unknown> | null)
            ?.stock_position ?? quantityAvailable
        );
    const monthsOfCover = item
      ? item.months_of_cover
      : Number(
          (rec?.inventory_snapshot as Record<string, unknown> | null)
            ?.months_of_cover ?? 0
        );

    readinessBySku[skuKey] = evaluateMarketingReadiness({
      sku: skuKey,
      productName: item?.product_name ?? rec?.product_name ?? null,
      quantityAvailable,
      stockPosition,
      monthsOfCover,
      overstockEligible: Boolean(item),
      lastSyncAt,
      maxStaleHours: policy.inventoryMaxStaleHours,
      hasConfirmedPhoto: photoInfo?.confirmedActive ?? false,
      hasUnconfirmedPhotoCandidate: photoInfo?.hasSuggestedPhoto ?? false,
      isAlreadyQueued: queuedSkuSet.has(skuKey),
      hasActiveCampaign: activeCampaignSkuSet.has(skuKey),
      recommendationCreatedAt: rec?.analysis_generated_at ?? null,
      recommendationValidityDays: policy.recommendationValidityDays,
      hasApprovedPreorderPromotion: coordPromo?.isPreorder ?? false,
      hasPromotionConflict: promoCoordination.conflicts.some(
        (c) => c.sku === skuKey
      ),
      aiAdvertisable: rec?.ai_review?.advertisable ?? null,
    });
  }

  const reconciliation = buildQueueReconciliationReport(
    campaignQueueSelections,
    {
      validityDays: policy.recommendationValidityDays,
    }
  );
  const reconciliationById: Record<
    string,
    {
      recommendedAction: "keep" | "supersede_duplicate" | "expire";
      duplicateOfId: string | null;
      isExpired: boolean;
      note: string;
    }
  > = {};
  for (const r of reconciliation) {
    reconciliationById[r.id] = {
      recommendedAction: r.recommendedAction,
      duplicateOfId: r.duplicateOfId,
      isExpired: r.isExpired,
      note: r.note,
    };
  }

  const lifecycleSelections = (
    (lifecycleSelectionsRes.data ?? []) as TrackerSelectionInput[]
  ).filter(
    (s) =>
      s.source_type !== "ai_recommendation" &&
      s.source_type !== "overstock_score"
  );

  const trackerEntries = buildOverstockCampaignTracker({
    companySlug: params.company,
    selections: lifecycleSelections,
    posts: allOverstockPosts,
    runWeekById,
    productNameBySku,
    photos: photos as unknown as MinimalPhotoRecord[],
    reconciliationById,
    canAddToCurrentCampaign: Boolean(
      currentCampaign && currentCampaign.remainingSlots > 0
    ),
    currentRunOverstockSkus,
  });
  const trackerPartition = partitionOverstockTrackerEntries(trackerEntries);

  const calendarWeekStart = getJamaicaWeekStartIso();
  const calendarWeekHasCampaign = visibleRuns.some(
    (run) => run.week_start === calendarWeekStart
  );

  let scoreBySku: Record<string, { opportunityScore: number; rank: number }> =
    {};
  try {
    const scored = scoreOverstockCandidates(
      await getOverstockScoringCandidates(company.id)
    );
    scoreBySku = Object.fromEntries(
      scored.map((row) => [
        row.sku.trim().toUpperCase(),
        { opportunityScore: row.opportunity_score, rank: row.rank },
      ])
    );
  } catch {
    scoreBySku = {};
  }

  const readyForMarketing = selectReadyForMarketingProducts({
    items,
    readinessBySku,
    scoreBySku,
  });

  const expiredOrDisqualifiedCount = lifecycleSelections.filter((s) =>
    ["cancelled", "expired", "disqualified", "superseded"].includes(s.status)
  ).length;

  const syncStaleInfo = isInventorySyncStale(
    lastSyncAt,
    policy.inventoryMaxStaleHours
  );

  const enrichment: OverstockDashboardEnrichment = {
    lastInventorySyncAt: lastSyncAt,
    inventorySyncStale: syncStaleInfo.stale,
    policy,
    queuedSelections: campaignQueueSelections,
    reconciliation,
    trackerEntries: trackerPartition.current,
    trackerHistoryEntries: trackerPartition.history,
    currentCampaign,
    calendarWeekStart,
    calendarWeekHasCampaign,
    campaignStart,
    readyForMarketing,
    expiredOrDisqualifiedCount,
    activeOverstockCampaignCount: activePosts.length,
    photoConfirmRequiredCount,
    promotionConflicts: promoCoordination.conflicts,
    readinessBySku,
    photoPreviewBySku,
    promoSummaryBySku,
    activePostBySku,
    performanceReport,
    activePlatforms: Array.isArray(brandConfigRes.data?.active_platforms)
      ? brandConfigRes.data.active_platforms
      : ["Instagram", "Facebook"],
    maxAuthorizedExpenditureUsd: getStandaloneAdMaxExpenditureUsd(),
  };

  const tabParam = searchParams?.tab;
  const initialTab =
    tabParam === "photos" ||
    tabParam === "inventory" ||
    tabParam === "performance" ||
    tabParam === "recommendations"
      ? tabParam
      : "recommendations";

  return (
    <ClientLayout
      companySlug={params.company}
      companyName={company.name}
      sessionUser={sessionUser}
      notificationCount={pendingApprovalCount}
    >
      <ClientOverstockView
        slug={params.company}
        items={items}
        initialQueued={queued}
        initialRecommendations={recommendations}
        initialTab={initialTab}
        userEmail={sessionUser.email}
        loadError={loadError}
        currentRunStatus={currentRunStatus}
        enrichment={enrichment}
      />
    </ClientLayout>
  );
}
