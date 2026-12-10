import { redirect } from "next/navigation";

import { ClientLayout } from "@/components/layout/ClientLayout";
import {
  ClientOverstockView,
  type OverstockDashboardEnrichment,
} from "@/components/client/ClientOverstockView";
import { canAccessOperatorTools } from "@/lib/auth/roles";
import { getCompanyPageContext } from "@/lib/data/company-page";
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
import { getLastInventorySyncTimestamp } from "@/lib/overstock/validation";
import { enrichPhotosWithLiveOverstock } from "@/lib/products/overstock-review";
import { coordinatePromotionsWithOverstock } from "@/lib/promotions/coordination";
import { loadCompanyPromotions } from "@/lib/promotions/server";
import {
  getLatestRecommendations,
  getOverstockItems,
  getQueuedSelection,
  type OverstockItem,
  type OverstockRecommendation,
  type QueuedOverstockSelection,
} from "@/lib/queries/overstock";
import { createAdminClient } from "@/lib/supabase/server";
import type { ProductPhoto } from "@/lib/supabase/types";

type PageProps = {
  params: { company: string };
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

export default async function ClientOverstockPage({ params }: PageProps) {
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
    contentRunRes,
    allQueuedSelections,
    inactiveSelectionsRes,
    lastSyncAt,
    policy,
    promotions,
    photosRes,
    activeOverstockPostsRes,
    performanceReport,
  ] = await Promise.all([
    admin
      .from("content_runs")
      .select("*")
      .eq("company_id", company.id)
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle(),
    listQueuedOverstockSelections(company.id, {
      includeUat: false,
    }).catch(() => [] as QueueSelectionRecord[]),
    admin
      .from("overstock_selections")
      .select("id, skus, status, created_at")
      .eq("company_id", company.id)
      .in("status", ["cancelled", "expired", "disqualified", "superseded"])
      .order("created_at", { ascending: false })
      .limit(20),
    getLastInventorySyncTimestamp().catch(() => null),
    loadOverstockPolicyConfig(),
    loadCompanyPromotions(company.id).catch(() => []),
    admin.from("product_photos").select("*").eq("company_id", company.id),
    admin
      .from("posts")
      .select(
        "id, run_id, concept, pipeline_stage, gate1_status, gate2_status, overstock_recommendation_id, overstock_sku, offer_validation_status, offer_validation_reason, published_at, archived_at"
      )
      .eq("company_id", company.id)
      .not("overstock_recommendation_id", "is", null)
      .order("created_at", { ascending: false })
      .limit(50),
    buildOverstockPerformanceReport(company.id, 14).catch(
      () => EMPTY_PERFORMANCE_REPORT
    ),
  ]);

  const currentRunStatus = contentRunRes.data?.status ?? null;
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

  const queuedSkuSet = new Set(
    allQueuedSelections.flatMap((s) =>
      s.skus.map((sku: string) => sku.trim().toUpperCase())
    )
  );
  const activePosts = (activeOverstockPostsRes.data ?? []).filter(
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

  const reconciliation = buildQueueReconciliationReport(allQueuedSelections, {
    validityDays: policy.recommendationValidityDays,
  });
  const syncStaleInfo = isInventorySyncStale(
    lastSyncAt,
    policy.inventoryMaxStaleHours
  );

  const enrichment: OverstockDashboardEnrichment = {
    lastInventorySyncAt: lastSyncAt,
    inventorySyncStale: syncStaleInfo.stale,
    policy,
    queuedSelections: allQueuedSelections,
    reconciliation,
    expiredOrDisqualifiedCount: (inactiveSelectionsRes.data ?? []).length,
    activeOverstockCampaignCount: activePosts.length,
    photoConfirmRequiredCount,
    promotionConflicts: promoCoordination.conflicts,
    readinessBySku,
    photoPreviewBySku,
    promoSummaryBySku,
    activePostBySku,
    performanceReport,
  };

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
        userEmail={sessionUser.email}
        loadError={loadError}
        currentRunStatus={currentRunStatus}
        enrichment={enrichment}
      />
    </ClientLayout>
  );
}
