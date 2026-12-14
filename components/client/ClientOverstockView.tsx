"use client";

import { useMemo, useState, useTransition, useEffect } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  AlertTriangle,
  BarChart3,
  Camera,
  CheckCircle2,
  Clock,
  ImageIcon,
  Layers,
  Package,
  Play,
  PlusCircle,
  RefreshCw,
  Sparkles,
  Tag,
} from "lucide-react";
import { toast } from "sonner";

import { OverstockPerformancePanel } from "@/components/client/OverstockPerformancePanel";
import {
  OverstockQueueReconciliationPanel,
  type CurrentActiveCampaignInfo,
} from "@/components/client/OverstockQueueReconciliationPanel";
import { ProductPhotoLibrary } from "@/components/dashboard/ProductPhotoLibrary";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { useRunNowPipeline } from "@/lib/hooks/use-run-now-pipeline";
import type { OverstockPolicyConfig } from "@/lib/overstock/config";
import type { OverstockPerformanceReport } from "@/lib/overstock/performance";
import type {
  QueueReconciliationItem,
  QueueSelectionRecord,
} from "@/lib/overstock/queue";
import type {
  MarketingReadinessResult,
  MarketingReadinessState,
} from "@/lib/overstock/readiness";
import type { ReadyForMarketingProduct } from "@/lib/overstock/ready-marketing";
import {
  defaultStandaloneAspectRatio,
  STANDALONE_AD_ASPECT_RATIOS,
  STANDALONE_AD_COST_ESTIMATE_USD,
  STANDALONE_AD_MAX_EXPENDITURE_USD,
} from "@/lib/overstock/generate-ad-now-estimate";
import {
  campaignWorkspaceHref,
  type CampaignStartEligibility,
} from "@/lib/utils/campaign-start";
import type { OverstockTrackerEntry } from "@/lib/overstock/tracker";
import type { PromotionConflict } from "@/lib/promotions/coordination";
import type {
  OverstockItem,
  OverstockRecommendation,
  QueuedOverstockSelection,
} from "@/lib/queries/overstock";
import { cn } from "@/lib/utils";

export type OverstockDashboardEnrichment = {
  lastInventorySyncAt: string | null;
  inventorySyncStale: boolean;
  policy: OverstockPolicyConfig;
  queuedSelections: QueueSelectionRecord[];
  reconciliation: QueueReconciliationItem[];
  trackerEntries?: OverstockTrackerEntry[];
  trackerHistoryEntries?: OverstockTrackerEntry[];
  currentCampaign?: CurrentActiveCampaignInfo | null;
  calendarWeekStart?: string;
  calendarWeekHasCampaign?: boolean;
  campaignStart?: CampaignStartEligibility;
  readyForMarketing?: ReadyForMarketingProduct[];
  expiredOrDisqualifiedCount: number;
  activeOverstockCampaignCount: number;
  photoConfirmRequiredCount: number;
  promotionConflicts: PromotionConflict[];
  readinessBySku: Record<string, MarketingReadinessResult>;
  photoPreviewBySku: Record<
    string,
    { url: string | null; confirmedActive: boolean; hasSuggested: boolean }
  >;
  promoSummaryBySku: Record<string, string>;
  activePostBySku: Record<
    string,
    { id: string; stage: string; validationStatus: string | null }
  >;
  performanceReport: OverstockPerformanceReport;
  activePlatforms?: string[];
  maxAuthorizedExpenditureUsd?: number;
};

type ClientOverstockViewProps = {
  slug: string;
  items: OverstockItem[];
  initialQueued: QueuedOverstockSelection | null;
  initialRecommendations?: OverstockRecommendation[];
  initialTab?: ActiveTab;
  userEmail: string | null;
  loadError?: string | null;
  currentRunStatus: string | null;
  enrichment?: OverstockDashboardEnrichment;
};

type PendingAddTarget = {
  sku: string;
  productName: string;
  selectionId?: string;
  recommendationId?: string;
  photoReady: boolean;
};

type PendingGenerateTarget = {
  sku: string;
  productName: string;
  photoUrl: string | null;
};

type GeneratedAdLinks = {
  sku: string;
  postId: string;
  viewAdvertisement: string;
  editInCreativeCenter: string;
};

type ActiveTab = "recommendations" | "inventory" | "photos" | "performance";

function formatUtcTimestamp(iso: string): string {
  try {
    return new Intl.DateTimeFormat("en-US", {
      month: "short",
      day: "numeric",
      year: "numeric",
      hour: "numeric",
      minute: "2-digit",
      timeZone: "America/Jamaica",
    }).format(new Date(iso));
  } catch {
    return iso;
  }
}

function formatCurrencyJMD(value: number): string {
  return `J$${Math.round(value).toLocaleString()}`;
}

function formatNumber(value: number): string {
  return Math.round(value).toLocaleString();
}

function snapshotNumber(
  snapshot: Record<string, unknown> | null,
  key: string
): number | null {
  if (!snapshot) return null;
  const value = snapshot[key];
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function readinessBadgeStyle(state: MarketingReadinessState): string {
  switch (state) {
    case "ready_for_marketing":
      return "bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300";
    case "product_photograph_required":
      return "bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-300";
    case "already_queued":
    case "active_campaign_exists":
      return "bg-sky-100 text-sky-800 dark:bg-sky-950 dark:text-sky-300";
    case "inventory_unavailable":
    case "inventory_data_stale":
    case "recommendation_expired":
      return "bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-300";
    case "requires_operator_review":
    default:
      return "bg-violet-100 text-violet-800 dark:bg-violet-950 dark:text-violet-300";
  }
}

function CoverBadge({ months }: { months: number }) {
  const isDanger = months > 12;
  return (
    <span
      className={cn(
        "inline-flex min-w-[4.5rem] items-center justify-center rounded-md px-2 py-0.5 text-xs font-semibold tabular-nums",
        isDanger
          ? "bg-[#fdf2f2] text-[#CC2B2B] dark:bg-red-950/60 dark:text-red-300"
          : "bg-[#FFF8E6] text-[#B45309] dark:bg-amber-950/60 dark:text-amber-300"
      )}
    >
      {months.toFixed(1)} mo
    </span>
  );
}

const WORKFLOW_STAGES = [
  { step: "1", label: "Inventory Analysis", sub: "Deterministic score (35/30/20/15)" },
  { step: "2", label: "Recommendation Approval", sub: "Operator reviews score & readiness" },
  { step: "3", label: "Marketing Queue", sub: "Deduped, up to 3/week + carry-forward" },
  { step: "4", label: "Concept Approval", sub: "Content Workspace Gate 1" },
  { step: "5", label: "Creative Approval", sub: "Content Workspace Gate 2" },
  { step: "6", label: "Publication Auth", sub: "Final stock & offer revalidation" },
];

export function ClientOverstockView({
  slug,
  items,
  initialQueued,
  initialRecommendations = [],
  initialTab = "recommendations",
  userEmail,
  loadError = null,
  currentRunStatus,
  enrichment,
}: ClientOverstockViewProps) {
  const router = useRouter();
  const approveHref = `/dashboard/${slug}/approve`;
  const promotionsHref = `/dashboard/${slug}/promotions`;
  const { running, runNow } = useRunNowPipeline(slug);
  const campaignStart = enrichment?.campaignStart;
  const [confirmCampaignStart, setConfirmCampaignStart] = useState(false);
  const canStartOrRecover = campaignStart
    ? campaignStart.action === "start" || campaignStart.action === "recover"
    : currentRunStatus == null || currentRunStatus === "pending";

  const [activeTab, setActiveTab] = useState<ActiveTab>(initialTab);
  const [onlyOver12, setOnlyOver12] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [postCount, setPostCount] = useState(1);
  const [queued, setQueued] = useState<QueuedOverstockSelection | null>(
    initialQueued
  );
  const [recommendations, setRecommendations] = useState<
    OverstockRecommendation[]
  >(initialRecommendations);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();
  const [isAnalyzing, setIsAnalyzing] = useState(false);
  const [approvingId, setApprovingId] = useState<string | null>(null);
  const [pendingAddTarget, setPendingAddTarget] =
    useState<PendingAddTarget | null>(null);
  const [addingToCurrent, setAddingToCurrent] = useState(false);
  const [pendingGenerateTarget, setPendingGenerateTarget] =
    useState<PendingGenerateTarget | null>(null);
  const [generatePlatform, setGeneratePlatform] = useState("instagram");
  const [generateAspectRatio, setGenerateAspectRatio] = useState("4:5");
  const [generatingAd, setGeneratingAd] = useState(false);
  const [generateProgress, setGenerateProgress] = useState<string | null>(null);
  const [generatedAd, setGeneratedAd] = useState<GeneratedAdLinks | null>(null);

  const currentCampaign = enrichment?.currentCampaign ?? null;
  const currentCampaignSkuSet = useMemo(
    () =>
      new Set(
        (currentCampaign?.existingSkus ?? []).map((s) => s.trim().toUpperCase())
      ),
    [currentCampaign]
  );

  async function confirmAddToCurrentCampaign(
    overrideReason?: string
  ): Promise<void> {
    if (!pendingAddTarget) return;
    setAddingToCurrent(true);
    setActionError(null);
    setSuccessMessage(null);
    try {
      const response = await fetch("/api/overstock/add-to-current-campaign", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          confirmed: true,
          sku: pendingAddTarget.sku,
          selectionId: pendingAddTarget.selectionId,
          recommendationId: pendingAddTarget.recommendationId,
          cooldownOverrideReason: overrideReason,
        }),
      });
      const payload = (await response.json()) as {
        data: {
          post?: { id: string };
          weekStart?: string;
          message?: string;
          overridable?: boolean;
        } | null;
        error: string | null;
      };

      if (!response.ok || payload.error || !payload.data) {
        if (
          response.status === 409 &&
          payload.data?.overridable &&
          !overrideReason
        ) {
          const reason = window.prompt(
            `${payload.error}\n\nEnter a business justification to override the repeat-campaign cooldown:`
          );
          if (reason && reason.trim().length >= 5) {
            setAddingToCurrent(false);
            return confirmAddToCurrentCampaign(reason.trim());
          }
        }
        throw new Error(
          payload.error ?? "Failed to add overstock concept to current campaign."
        );
      }

      const msg =
        payload.data.message ??
        `Added ${pendingAddTarget.sku} to current campaign for Gate 1 review.`;
      setSuccessMessage(msg);
      toast.success(msg);
      setPendingAddTarget(null);
      setSelected(new Set());
      router.refresh();
    } catch (error) {
      const msg =
        error instanceof Error
          ? error.message
          : "Failed to add overstock concept to current campaign.";
      setActionError(msg);
      toast.error(msg);
    } finally {
      setAddingToCurrent(false);
    }
  }

  useEffect(() => {
    setRecommendations(initialRecommendations);
  }, [initialRecommendations]);

  useEffect(() => {
    setQueued(initialQueued);
  }, [initialQueued]);

  const visibleItems = useMemo(
    () =>
      onlyOver12 ? items.filter((item) => item.months_of_cover > 12) : items,
    [items, onlyOver12]
  );

  const selectedItems = useMemo(
    () => visibleItems.filter((item) => selected.has(item.sku)),
    [visibleItems, selected]
  );

  const selectedExcessValue = useMemo(
    () => selectedItems.reduce((sum, item) => sum + item.excess_value_local, 0),
    [selectedItems]
  );

  const allVisibleSelected =
    visibleItems.length > 0 &&
    visibleItems.every((item) => selected.has(item.sku));

  const actionsBusy =
    isPending || running || approvingId !== null || generatingAd;

  const generatePlatformOptions = useMemo(() => {
    const configured = (enrichment?.activePlatforms ?? [])
      .map((value) => value.trim().toLowerCase())
      .filter((value) => value === "instagram" || value === "facebook");
    return configured.length > 0 ? configured : ["instagram", "facebook"];
  }, [enrichment?.activePlatforms]);

  async function confirmGenerateAdNow(retry = false): Promise<void> {
    if (!pendingGenerateTarget || generatingAd) return;
    setGeneratingAd(true);
    setGenerateProgress("Revalidating inventory and locking this SKU...");
    setActionError(null);
    setSuccessMessage(null);
    try {
      const response = await fetch("/api/overstock/generate-ad-now", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          confirmed: true,
          sku: pendingGenerateTarget.sku,
          platform: generatePlatform,
          aspectRatio: generateAspectRatio,
          retry,
        }),
      });
      const payload = (await response.json()) as {
        data: {
          post?: { id: string };
          links?: {
            viewAdvertisement?: string;
            editInCreativeCenter?: string;
          };
          message?: string;
          retryRequired?: boolean;
          postId?: string;
          overridable?: boolean;
        } | null;
        error: string | null;
      };

      if (!response.ok || payload.error || !payload.data?.post) {
        if (response.status === 409 && payload.data?.retryRequired) {
          throw new Error(
            payload.error ??
              "This advertisement failed production. Use Retry production in Content Workspace."
          );
        }
        throw new Error(
          payload.error ?? "Failed to generate the standalone advertisement."
        );
      }

      setGenerateProgress("Advertisement submitted for marketing review.");
      const links = payload.data.links;
      if (links?.viewAdvertisement && links.editInCreativeCenter && payload.data.post.id) {
        setGeneratedAd({
          sku: pendingGenerateTarget.sku,
          postId: payload.data.post.id,
          viewAdvertisement: links.viewAdvertisement,
          editInCreativeCenter: links.editInCreativeCenter,
        });
      }
      const msg =
        payload.data.message ??
        `Generated advertisement for ${pendingGenerateTarget.sku} and submitted it for marketing review.`;
      setSuccessMessage(msg);
      toast.success(msg);
      setPendingGenerateTarget(null);
      router.refresh();
    } catch (error) {
      const msg =
        error instanceof Error
          ? error.message
          : "Failed to generate the standalone advertisement.";
      setActionError(msg);
      toast.error(msg);
    } finally {
      setGeneratingAd(false);
      setGenerateProgress(null);
    }
  }

  const topThree = useMemo(
    () => recommendations.filter((r) => r.rank <= 3),
    [recommendations]
  );
  const alternates = useMemo(
    () => recommendations.filter((r) => r.rank > 3),
    [recommendations]
  );

  const readinessSummary = useMemo(() => {
    const assessments = Object.values(enrichment?.readinessBySku ?? {});
    let ready = 0;
    let photoRequired = 0;
    for (const a of assessments) {
      if (a.state === "ready_for_marketing") ready += 1;
      if (a.state === "product_photograph_required") photoRequired += 1;
    }
    return { ready, photoRequired };
  }, [enrichment?.readinessBySku]);

  function toggleSku(sku: string) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(sku)) next.delete(sku);
      else next.add(sku);
      return next;
    });
  }

  function toggleSelectAll() {
    if (allVisibleSelected) {
      setSelected((prev) => {
        const next = new Set(prev);
        for (const item of visibleItems) next.delete(item.sku);
        return next;
      });
      return;
    }
    setSelected((prev) => {
      const next = new Set(prev);
      for (const item of visibleItems) next.add(item.sku);
      return next;
    });
  }

  async function queueSelection(
    cooldownOverrideReason?: string
  ): Promise<QueuedOverstockSelection> {
    if (selectedItems.length === 0) {
      throw new Error("Select at least one item to queue.");
    }
    const skus = selectedItems.map((item) => item.sku);
    const count = Math.min(3, Math.max(1, Math.round(postCount) || 1));

    const response = await fetch("/api/overstock/queue", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        skus,
        postCount: count,
        email: userEmail,
        cooldownOverrideReason,
      }),
    });
    const payload = (await response.json()) as {
      data: (QueuedOverstockSelection & { overridable?: boolean }) | null;
      error: string | null;
    };

    if (!response.ok || payload.error || !payload.data) {
      if (
        response.status === 409 &&
        payload.data &&
        "overridable" in payload.data &&
        payload.data.overridable &&
        !cooldownOverrideReason
      ) {
        const reason = window.prompt(
          `${payload.error}\n\nEnter a business justification to override the repeat-campaign cooldown:`
        );
        if (reason && reason.trim().length >= 5) {
          return queueSelection(reason.trim());
        }
      }
      throw new Error(payload.error ?? "Failed to queue selection.");
    }

    return payload.data;
  }

  function handleQueue() {
    if (selectedItems.length === 0) return;
    setActionError(null);
    setSuccessMessage(null);
    startTransition(async () => {
      try {
        const data = await queueSelection();
        setQueued(data);
        setSelected(new Set());
        setSuccessMessage(
          "Queued for the next weekly campaign. Eligible selections are added alongside the 7 regular marketing concepts."
        );
        toast.success("Overstock selection queued.");
        router.refresh();
      } catch (error) {
        const msg =
          error instanceof Error ? error.message : "Failed to queue selection.";
        setActionError(msg);
        toast.error(msg);
      }
    });
  }

  function handleQueueReadyProduct(sku: string) {
    setActionError(null);
    setSuccessMessage(null);
    setApprovingId(sku);
    startTransition(async () => {
      try {
        const response = await fetch("/api/overstock/queue", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            skus: [sku],
            postCount: 1,
            email: userEmail,
          }),
        });
        const payload = (await response.json()) as {
          data: QueuedOverstockSelection | null;
          error: string | null;
        };
        if (!response.ok || payload.error || !payload.data) {
          throw new Error(payload.error ?? "Failed to queue selection.");
        }
        setQueued(payload.data);
        setSuccessMessage(
          `Queued ${sku} for the next weekly campaign.`
        );
        toast.success(`${sku} queued for the next campaign.`);
        router.refresh();
      } catch (error) {
        const msg =
          error instanceof Error ? error.message : "Failed to queue selection.";
        setActionError(msg);
        toast.error(msg);
      } finally {
        setApprovingId(null);
      }
    });
  }

  function handleRunAnalysis() {
    setActionError(null);
    setSuccessMessage(null);
    setIsAnalyzing(true);

    startTransition(async () => {
      try {
        const response = await fetch("/api/overstock/analyze", {
          method: "POST",
        });
        const payload = (await response.json()) as {
          data: { recommendations: OverstockRecommendation[]; count: number } | null;
          error: string | null;
        };
        if (!response.ok || payload.error || !payload.data) {
          throw new Error(payload.error ?? "Failed to run analysis.");
        }
        setRecommendations(payload.data.recommendations);
        setSuccessMessage(
          payload.data.recommendations.length > 0
            ? `Analysis complete — ${payload.data.recommendations.length} recommendations scored (top 3 + 3 alternates).`
            : "Analysis complete — no eligible recommendations after scoring filters."
        );
        toast.success("Overstock analysis refreshed.");
        router.refresh();
      } catch (error) {
        const msg =
          error instanceof Error ? error.message : "Failed to run analysis.";
        setActionError(msg);
        toast.error(msg);
      } finally {
        setIsAnalyzing(false);
      }
    });
  }

  async function handleApproveRecommendation(
    rec: OverstockRecommendation,
    cooldownOverrideReason?: string
  ) {
    setActionError(null);
    setSuccessMessage(null);
    setApprovingId(rec.id);

    try {
      const response = await fetch(
        `/api/overstock/recommendations/${rec.id}/approve`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            post_count: 1,
            cooldownOverrideReason,
          }),
        }
      );
      const payload = (await response.json()) as {
        data: { overridable?: boolean } | null;
        error: string | null;
      };

      if (!response.ok || payload.error) {
        if (
          response.status === 409 &&
          payload.data?.overridable &&
          !cooldownOverrideReason
        ) {
          const reason = window.prompt(
            `${payload.error}\n\nEnter a business justification to override the repeat-campaign cooldown:`
          );
          if (reason && reason.trim().length >= 5) {
            await handleApproveRecommendation(rec, reason.trim());
            return;
          }
        }
        throw new Error(payload.error ?? "Failed to approve recommendation.");
      }

      const recPrimarySku = rec.skus[0] ?? "SKU";
      toast.success(`Approved ${recPrimarySku} and queued for the next weekly campaign.`);
      setSuccessMessage(
        `Approved ${recPrimarySku} (${rec.product_name}) and added to the marketing queue.`
      );
      router.refresh();
    } catch (error) {
      const msg =
        error instanceof Error
          ? error.message
          : "Failed to approve recommendation.";
      setActionError(msg);
      toast.error(msg);
    } finally {
      setApprovingId(null);
    }
  }

  function renderRecommendationCard(
    rec: OverstockRecommendation,
    isAlternate: boolean
  ) {
    const primarySku = rec.skus[0] ?? "";
    const skuKey = primarySku.trim().toUpperCase();
    const readiness = enrichment?.readinessBySku[skuKey];
    const photo = enrichment?.photoPreviewBySku[skuKey];
    const promoSummary = enrichment?.promoSummaryBySku[skuKey];
    const activePost = enrichment?.activePostBySku[skuKey];
    const aiAngle =
      rec.ai_review?.narrative ??
      rec.selection_reason ??
      null;

    const localStock =
      snapshotNumber(rec.inventory_snapshot, "quantity_available") ?? 0;
    const totalPosition =
      snapshotNumber(rec.inventory_snapshot, "stock_position") ?? localStock;
    const incomingDelta = Math.max(0, totalPosition - localStock);
    const moc = snapshotNumber(rec.inventory_snapshot, "months_of_cover") ?? 0;
    const excessUnits =
      snapshotNumber(rec.inventory_snapshot, "excess_units") ?? 0;
    const excessValue =
      snapshotNumber(rec.inventory_snapshot, "excess_value_local") ?? 0;
    const isApproving = approvingId === rec.id;
    const canQueue =
      rec.status === "recommended" &&
      (!readiness ||
        readiness.state === "ready_for_marketing" ||
        readiness.state === "product_photograph_required");

    return (
      <Card
        key={rec.id}
        className={cn(
          "flex flex-col justify-between border-[#E5E7EB] bg-white p-4 dark:border-[#2a2a2a] dark:bg-[#161616]",
          !isAlternate && "border-l-4 border-l-[#CC2B2B]"
        )}
      >
        <div className="space-y-3">
          {/* Header with photo thumbnail + SKU + scores */}
          <div className="flex items-start gap-3">
            <div className="relative flex h-16 w-16 shrink-0 items-center justify-center overflow-hidden rounded-lg border border-[#E5E7EB] bg-[#f8fafc] dark:border-[#2a2a2a] dark:bg-[#1f1f1f]">
              {photo?.url ? (
                /* eslint-disable-next-line @next/next/no-img-element */
                <img
                  src={photo.url}
                  alt={rec.product_name}
                  className="max-h-full max-w-full object-contain p-1"
                />
              ) : (
                <ImageIcon className="h-6 w-6 text-[#9ca3af]" />
              )}
              {photo?.confirmedActive ? (
                <span
                  title="Confirmed & active product photograph"
                  className="absolute bottom-0.5 right-0.5 rounded bg-emerald-600 px-1 py-0.5 text-[9px] font-semibold text-white"
                >
                  OK
                </span>
              ) : photo?.hasSuggested ? (
                <span
                  title="Suggested photo awaiting operator confirmation"
                  className="absolute bottom-0.5 right-0.5 rounded bg-amber-600 px-1 py-0.5 text-[9px] font-semibold text-white"
                >
                  REV
                </span>
              ) : null}
            </div>

            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-semibold uppercase text-slate-700 dark:bg-[#222] dark:text-slate-300">
                  #{rec.rank} {isAlternate ? "Alternate" : "Top Pick"}
                </span>
                <span className="font-mono text-xs font-semibold text-[#111111] dark:text-white">
                  {primarySku}
                </span>
                <span className="ml-auto rounded-md bg-slate-900 px-2 py-0.5 text-xs font-semibold tabular-nums text-white dark:bg-slate-100 dark:text-slate-900">
                  Score {Math.round(rec.opportunity_score)}/100
                </span>
              </div>
              <h4
                className="mt-1 truncate text-sm font-semibold text-[#111111] dark:text-white"
                title={rec.product_name}
              >
                {rec.product_name}
              </h4>

              {/* Marketing Readiness Badge (Explicitly separate from opportunity score) */}
              {readiness ? (
                <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                  <span
                    className={cn(
                      "rounded-full px-2 py-0.5 text-[10px] font-semibold",
                      readinessBadgeStyle(readiness.state)
                    )}
                    title={readiness.reasons.join(" ")}
                  >
                    {readiness.label}
                  </span>
                  {incomingDelta > 0 ? (
                    <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] text-[#6b7280] dark:bg-[#222] dark:text-slate-400">
                      +{formatNumber(incomingDelta)} incoming (not advertised)
                    </span>
                  ) : null}
                </div>
              ) : null}
            </div>
          </div>

          {/* Metrics grid */}
          <div className="grid grid-cols-2 gap-2 rounded-lg bg-[#f8fafc] p-2.5 text-xs dark:bg-[#0f0f0f] sm:grid-cols-4">
            <div>
              <p className="text-[10px] text-[#6b7280] dark:text-slate-400">
                Available (Local)
              </p>
              <p className="font-semibold tabular-nums text-[#111111] dark:text-white">
                {formatNumber(localStock)}
              </p>
            </div>
            <div>
              <p className="text-[10px] text-[#6b7280] dark:text-slate-400">
                Total Position
              </p>
              <p className="font-semibold tabular-nums text-[#111111] dark:text-white">
                {formatNumber(totalPosition)}
              </p>
            </div>
            <div>
              <p className="text-[10px] text-[#6b7280] dark:text-slate-400">
                Months of Cover
              </p>
              <p className="font-semibold tabular-nums text-[#111111] dark:text-white">
                {moc.toFixed(1)} mo
              </p>
            </div>
            <div>
              <p className="text-[10px] text-[#6b7280] dark:text-slate-400">
                Excess Value
              </p>
              <p className="font-semibold tabular-nums text-[#111111] dark:text-white">
                {formatCurrencyJMD(excessValue)}
              </p>
              <p className="text-[10px] tabular-nums text-[#6b7280] dark:text-slate-400">
                {formatNumber(excessUnits)} excess units
              </p>
            </div>
          </div>

          {/* AI interpretive review */}
          {aiAngle ? (
            <div className="space-y-1 text-xs text-[#374151] dark:text-slate-300">
              <p className="flex items-center gap-1 text-[11px] font-semibold text-[#6b7280] dark:text-slate-400">
                <Sparkles className="h-3 w-3 text-[#CC2B2B]" />
                AI Marketing Angle
              </p>
              <p className="line-clamp-3 leading-relaxed">{aiAngle}</p>
            </div>
          ) : null}

          {/* Promotion / campaign badges */}
          {promoSummary ? (
            <div className="flex items-start gap-1.5 rounded-md border border-emerald-200 bg-emerald-50/70 px-2.5 py-1.5 text-[11px] text-emerald-900 dark:border-emerald-900/50 dark:bg-emerald-950/30 dark:text-emerald-200">
              <Tag className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span>
                <strong>Coordinated Promotion:</strong> {promoSummary}
              </span>
            </div>
          ) : null}

          {activePost ? (
            <div className="flex items-center justify-between rounded-md border border-sky-200 bg-sky-50/70 px-2.5 py-1.5 text-[11px] text-sky-900 dark:border-sky-900/50 dark:bg-sky-950/30 dark:text-sky-200">
              <span>
                Active campaign concept ({activePost.stage}
                {activePost.validationStatus === "held" ? " · ON HOLD" : ""})
              </span>
              <Link href={approveHref} className="font-semibold underline">
                Review in Workspace
              </Link>
            </div>
          ) : null}

          {readiness && readiness.reasons.length > 0 && readiness.state !== "ready_for_marketing" ? (
            <p className="text-[11px] text-[#6b7280] dark:text-slate-400">
              {readiness.reasons[0]}
            </p>
          ) : null}
        </div>

        {/* Contextual actions */}
        <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-[#E5E7EB] pt-3 dark:border-[#2a2a2a]">
          {canQueue ? (
            <>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={actionsBusy || addingToCurrent}
                onClick={() => void handleApproveRecommendation(rec)}
                className="text-xs"
              >
                {isApproving ? "Queueing..." : "Queue for next campaign"}
              </Button>
              {currentCampaign ? (
                <Button
                  type="button"
                  size="sm"
                  disabled={
                    actionsBusy ||
                    addingToCurrent ||
                    currentCampaign.remainingSlots <= 0 ||
                    currentCampaignSkuSet.has(primarySku)
                  }
                  title={
                    currentCampaignSkuSet.has(primarySku)
                      ? `${primarySku} is already in the latest active campaign (${currentCampaign.weekStart}).`
                      : currentCampaign.remainingSlots <= 0
                        ? `Latest active campaign (${currentCampaign.weekStart}) has reached the weekly cap (${currentCampaign.existingOverstockCount}/${currentCampaign.maxWeeklyOverstockConcepts}).`
                        : `Generate 1 additional overstock concept for latest active campaign week ${currentCampaign.weekStart} into Gate 1 review.`
                  }
                  onClick={() =>
                    setPendingAddTarget({
                      sku: primarySku,
                      productName: rec.product_name,
                      recommendationId: rec.id,
                      photoReady: Boolean(photo?.confirmedActive),
                    })
                  }
                  className="bg-[#CC2B2B] text-xs text-white hover:bg-[#b02323]"
                >
                  <PlusCircle className="mr-1 h-3.5 w-3.5" />
                  Add to current campaign
                </Button>
              ) : null}
            </>
          ) : (
            <span className="text-xs font-medium text-[#6b7280] dark:text-slate-400">
              Status: {rec.status}
            </span>
          )}

          {!photo?.confirmedActive ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => setActiveTab("photos")}
              className="text-xs"
            >
              <Camera className="mr-1.5 h-3.5 w-3.5" />
              {photo?.hasSuggested ? "Confirm Photo" : "Review Photos"}
            </Button>
          ) : null}

          {activePost ? (
            <Link href={approveHref}>
              <Button type="button" size="sm" variant="outline" className="text-xs">
                Open Content Workspace
              </Button>
            </Link>
          ) : null}
        </div>
      </Card>
    );
  }

  function renderReadyProductCard(product: ReadyForMarketingProduct) {
    const skuKey = product.sku.trim().toUpperCase();
    const readiness = enrichment?.readinessBySku[skuKey];
    const photo = enrichment?.photoPreviewBySku[skuKey];
    const promoSummary = enrichment?.promoSummaryBySku[skuKey];
    const isQueueing = approvingId === product.sku;
    const incomingDelta = Math.max(
      0,
      product.stockPosition - product.quantityAvailable
    );

    return (
      <Card
        key={product.sku}
        className="flex flex-col justify-between border-[#E5E7EB] border-l-4 border-l-emerald-600 bg-white p-4 dark:border-[#2a2a2a] dark:bg-[#161616]"
      >
        <div className="space-y-3">
          <div className="flex items-start gap-3">
            <div className="relative flex h-16 w-16 shrink-0 items-center justify-center overflow-hidden rounded-lg border border-[#E5E7EB] bg-[#f8fafc] dark:border-[#2a2a2a] dark:bg-[#1f1f1f]">
              {photo?.url ? (
                /* eslint-disable-next-line @next/next/no-img-element */
                <img
                  src={photo.url}
                  alt={product.productName}
                  className="max-h-full max-w-full object-contain p-1"
                />
              ) : (
                <ImageIcon className="h-6 w-6 text-[#9ca3af]" />
              )}
              {photo?.confirmedActive ? (
                <span
                  title="Confirmed & active product photograph"
                  className="absolute bottom-0.5 right-0.5 rounded bg-emerald-600 px-1 py-0.5 text-[9px] font-semibold text-white"
                >
                  OK
                </span>
              ) : null}
            </div>

            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="rounded bg-emerald-100 px-1.5 py-0.5 text-[10px] font-semibold uppercase text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300">
                  Ready
                </span>
                <span className="font-mono text-xs font-semibold text-[#111111] dark:text-white">
                  {product.sku}
                </span>
                {product.opportunityScore != null ? (
                  <span className="ml-auto rounded-md bg-slate-900 px-2 py-0.5 text-xs font-semibold tabular-nums text-white dark:bg-slate-100 dark:text-slate-900">
                    Score {Math.round(product.opportunityScore)}/100
                  </span>
                ) : null}
              </div>
              <h4
                className="mt-1 truncate text-sm font-semibold text-[#111111] dark:text-white"
                title={product.productName}
              >
                {product.productName}
              </h4>
              {readiness ? (
                <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                  <span
                    className={cn(
                      "rounded-full px-2 py-0.5 text-[10px] font-semibold",
                      readinessBadgeStyle(readiness.state)
                    )}
                    title={readiness.reasons.join(" ")}
                  >
                    {readiness.label}
                  </span>
                  {incomingDelta > 0 ? (
                    <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] text-[#6b7280] dark:bg-[#222] dark:text-slate-400">
                      +{formatNumber(incomingDelta)} incoming (not advertised)
                    </span>
                  ) : null}
                </div>
              ) : null}
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2 rounded-lg bg-[#f8fafc] p-2.5 text-xs dark:bg-[#0f0f0f] sm:grid-cols-4">
            <div>
              <p className="text-[10px] text-[#6b7280] dark:text-slate-400">
                Available (Local)
              </p>
              <p className="font-semibold tabular-nums text-[#111111] dark:text-white">
                {formatNumber(product.quantityAvailable)}
              </p>
            </div>
            <div>
              <p className="text-[10px] text-[#6b7280] dark:text-slate-400">
                Total Position
              </p>
              <p className="font-semibold tabular-nums text-[#111111] dark:text-white">
                {formatNumber(product.stockPosition)}
              </p>
            </div>
            <div>
              <p className="text-[10px] text-[#6b7280] dark:text-slate-400">
                Months of Cover
              </p>
              <p className="font-semibold tabular-nums text-[#111111] dark:text-white">
                {product.monthsOfCover.toFixed(1)} mo
              </p>
            </div>
            <div>
              <p className="text-[10px] text-[#6b7280] dark:text-slate-400">
                Excess Value
              </p>
              <p className="font-semibold tabular-nums text-[#111111] dark:text-white">
                {formatCurrencyJMD(product.excessValueLocal)}
              </p>
              <p className="text-[10px] tabular-nums text-[#6b7280] dark:text-slate-400">
                {formatNumber(product.excessUnits)} excess units
              </p>
            </div>
          </div>

          {promoSummary ? (
            <div className="flex items-start gap-1.5 rounded-md border border-emerald-200 bg-emerald-50/70 px-2.5 py-1.5 text-[11px] text-emerald-900 dark:border-emerald-900/50 dark:bg-emerald-950/30 dark:text-emerald-200">
              <Tag className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span>
                <strong>Coordinated Promotion:</strong> {promoSummary}
              </span>
            </div>
          ) : null}
        </div>

        <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-[#E5E7EB] pt-3 dark:border-[#2a2a2a]">
          <Button
            type="button"
            size="sm"
            disabled={actionsBusy || addingToCurrent || generatingAd}
            onClick={() => {
              const platform = generatePlatformOptions.includes("instagram")
                ? "instagram"
                : generatePlatformOptions[0] ?? "instagram";
              setGeneratePlatform(platform);
              setGenerateAspectRatio(defaultStandaloneAspectRatio(platform));
              setPendingGenerateTarget({
                sku: product.sku,
                productName: product.productName,
                photoUrl: photo?.url ?? null,
              });
            }}
            className="bg-[#CC2B2B] text-xs text-white hover:bg-[#b02323]"
          >
            <Sparkles className="mr-1 h-3.5 w-3.5" />
            {generatingAd && pendingGenerateTarget?.sku === product.sku
              ? "Generating ad..."
              : "Generate Ad Now"}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={actionsBusy || addingToCurrent}
            onClick={() => handleQueueReadyProduct(product.sku)}
            className="text-xs"
          >
            {isQueueing ? "Queueing..." : "Queue for next campaign"}
          </Button>
          {currentCampaign ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={
                actionsBusy ||
                addingToCurrent ||
                currentCampaign.remainingSlots <= 0 ||
                currentCampaignSkuSet.has(skuKey)
              }
              title={
                currentCampaignSkuSet.has(skuKey)
                  ? `${product.sku} is already in the latest active campaign (${currentCampaign.weekStart}).`
                  : currentCampaign.remainingSlots <= 0
                    ? `Latest active campaign (${currentCampaign.weekStart}) has reached the weekly cap (${currentCampaign.existingOverstockCount}/${currentCampaign.maxWeeklyOverstockConcepts}).`
                    : `Generate 1 additional overstock concept for latest active campaign week ${currentCampaign.weekStart} into Gate 1 review.`
              }
              onClick={() =>
                setPendingAddTarget({
                  sku: product.sku,
                  productName: product.productName,
                  photoReady: Boolean(photo?.confirmedActive),
                })
              }
              className="text-xs"
            >
              <PlusCircle className="mr-1 h-3.5 w-3.5" />
              Add to latest active campaign
            </Button>
          ) : null}
        </div>
      </Card>
    );
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold text-[#111111] dark:text-white">
            Overstock &amp; Inventory Marketing
          </h1>
          <p className="mt-1 text-sm text-[#6b7280] dark:text-slate-400">
            Deterministic inventory opportunity scoring, marketing readiness,
            photo verification, promotion coordination, and campaign queueing.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Link href={promotionsHref}>
            <Button type="button" variant="outline" size="sm">
              <Tag className="mr-1.5 h-4 w-4" />
              Promotions
            </Button>
          </Link>
          <Link href={approveHref}>
            <Button type="button" variant="outline" size="sm">
              Content Workspace
            </Button>
          </Link>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={actionsBusy || isAnalyzing}
            onClick={handleRunAnalysis}
          >
            <RefreshCw
              className={cn("mr-1.5 h-4 w-4", isAnalyzing && "animate-spin")}
            />
            {isAnalyzing ? "Analyzing..." : "Refresh Analysis"}
          </Button>
          {canStartOrRecover ? (
            <Button
              type="button"
              size="sm"
              disabled={actionsBusy || running}
              onClick={() => setConfirmCampaignStart(true)}
              className="bg-[#CC2B2B] text-white hover:bg-[#b02323]"
            >
              <Play className="mr-1.5 h-4 w-4" />
              {running
                ? "Starting..."
                : campaignStart?.action === "recover"
                  ? "Recover campaign"
                  : "Run Weekly Campaign"}
            </Button>
          ) : campaignStart?.currentWeekRun ? (
            <Button asChild type="button" size="sm" variant="outline">
              <Link href={campaignWorkspaceHref(slug, campaignStart.targetWeek)}>
                {campaignStart.action === "progress"
                  ? "View campaign progress"
                  : "View current campaign"}
              </Link>
            </Button>
          ) : null}
        </div>
      </div>

      {/* Clear 6-stage lifecycle strip */}
      <div className="grid grid-cols-2 gap-2 rounded-xl border border-[#E5E7EB] bg-white p-3 dark:border-[#2a2a2a] dark:bg-[#161616] md:grid-cols-3 lg:grid-cols-6">
        {WORKFLOW_STAGES.map((stage) => (
          <div key={stage.step} className="flex items-start gap-2">
            <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[#CC2B2B]/10 text-[11px] font-bold text-[#CC2B2B]">
              {stage.step}
            </span>
            <div className="min-w-0">
              <p className="truncate text-xs font-semibold text-[#111111] dark:text-white">
                {stage.label}
              </p>
              <p className="truncate text-[10px] text-[#6b7280] dark:text-slate-400">
                {stage.sub}
              </p>
            </div>
          </div>
        ))}
      </div>

      {/* Summary KPI strip */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-7">
        <Card className="border-[#E5E7EB] bg-white p-3.5 dark:border-[#2a2a2a] dark:bg-[#161616]">
          <p className="flex items-center gap-1 text-[11px] font-medium text-[#6b7280] dark:text-slate-400">
            <Clock className="h-3.5 w-3.5" />
            Last ERP Sync
          </p>
          <p className="mt-1 text-xs font-semibold text-[#111111] dark:text-white">
            {enrichment?.lastInventorySyncAt
              ? formatUtcTimestamp(enrichment.lastInventorySyncAt)
              : "Unavailable"}
          </p>
          <span
            className={cn(
              "mt-1 inline-block rounded px-1.5 py-0.5 text-[10px] font-semibold",
              enrichment?.inventorySyncStale
                ? "bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-300"
                : "bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300"
            )}
          >
            {enrichment?.inventorySyncStale ? "Stale / Check Sync" : "Fresh"}
          </span>
        </Card>

        <Card className="border-[#E5E7EB] bg-white p-3.5 dark:border-[#2a2a2a] dark:bg-[#161616]">
          <p className="text-[11px] font-medium text-[#6b7280] dark:text-slate-400">
            Scored Picks
          </p>
          <p className="mt-1 text-xl font-semibold tabular-nums text-[#111111] dark:text-white">
            {topThree.length} + {alternates.length}
          </p>
          <p className="text-[10px] text-[#6b7280] dark:text-slate-400">
            Top 3 + alternates
          </p>
        </Card>

        <Card className="border-[#E5E7EB] bg-white p-3.5 dark:border-[#2a2a2a] dark:bg-[#161616]">
          <p className="text-[11px] font-medium text-[#6b7280] dark:text-slate-400">
            Marketing Ready
          </p>
          <p className="mt-1 text-xl font-semibold tabular-nums text-emerald-600 dark:text-emerald-400">
            {readinessSummary.ready}
          </p>
          <p className="text-[10px] text-[#6b7280] dark:text-slate-400">
            Confirmed photo + stock
          </p>
        </Card>

        <Card
          onClick={() => setActiveTab("photos")}
          className="cursor-pointer border-[#E5E7EB] bg-white p-3.5 transition hover:border-amber-400 dark:border-[#2a2a2a] dark:bg-[#161616]"
        >
          <p className="text-[11px] font-medium text-[#6b7280] dark:text-slate-400">
            Photo Review Needed
          </p>
          <p className="mt-1 text-xl font-semibold tabular-nums text-amber-600 dark:text-amber-400">
            {enrichment?.photoConfirmRequiredCount ?? 0}
          </p>
          <p className="text-[10px] text-[#6b7280] dark:text-slate-400">
            Click to review photos
          </p>
        </Card>

        <Card className="border-[#E5E7EB] bg-white p-3.5 dark:border-[#2a2a2a] dark:bg-[#161616]">
          <p className="text-[11px] font-medium text-[#6b7280] dark:text-slate-400">
            Queued Selections
          </p>
          <p className="mt-1 text-xl font-semibold tabular-nums text-[#111111] dark:text-white">
            {enrichment?.queuedSelections.length ?? (queued ? 1 : 0)}
          </p>
          <p className="text-[10px] text-[#6b7280] dark:text-slate-400">
            Cap: {enrichment?.policy.maxWeeklyOverstockConcepts ?? 3}/week
          </p>
        </Card>

        <Card className="border-[#E5E7EB] bg-white p-3.5 dark:border-[#2a2a2a] dark:bg-[#161616]">
          <p className="text-[11px] font-medium text-[#6b7280] dark:text-slate-400">
            Active Campaigns
          </p>
          <p className="mt-1 text-xl font-semibold tabular-nums text-sky-600 dark:text-sky-400">
            {enrichment?.activeOverstockCampaignCount ?? 0}
          </p>
          <p className="text-[10px] text-[#6b7280] dark:text-slate-400">
            In Content Workspace
          </p>
        </Card>

        <Card className="border-[#E5E7EB] bg-white p-3.5 dark:border-[#2a2a2a] dark:bg-[#161616]">
          <p className="text-[11px] font-medium text-[#6b7280] dark:text-slate-400">
            Expired / Disqualified
          </p>
          <p className="mt-1 text-xl font-semibold tabular-nums text-[#6b7280] dark:text-slate-400">
            {enrichment?.expiredOrDisqualifiedCount ?? 0}
          </p>
          <p className="text-[10px] text-[#6b7280] dark:text-slate-400">
            Historical lifecycle
          </p>
        </Card>
      </div>

      {/* Alerts */}
      {loadError ? (
        <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300">
          {loadError}
        </div>
      ) : null}
      {actionError ? (
        <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300">
          {actionError}
        </div>
      ) : null}
      {successMessage ? (
        <div className="flex flex-wrap items-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800 dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-300">
          <CheckCircle2 className="h-4 w-4 shrink-0" />
          <span>{successMessage}</span>
          {generatedAd ? (
            <>
              <Link href={generatedAd.viewAdvertisement}>
                <Button type="button" size="sm" className="text-xs">
                  View Advertisement
                </Button>
              </Link>
              <Link href={generatedAd.editInCreativeCenter}>
                <Button type="button" size="sm" variant="outline" className="text-xs">
                  Edit in Creative Center
                </Button>
              </Link>
            </>
          ) : null}
        </div>
      ) : null}
      {enrichment && enrichment.promotionConflicts.length > 0 ? (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-xs text-amber-900 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-200">
          <div className="flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 shrink-0" />
            <span>
              <strong>{enrichment.promotionConflicts.length} promotional conflict(s)</strong>{" "}
              detected with overstock SKUs. Review before generating campaigns.
            </span>
          </div>
          <Link href={promotionsHref} className="font-semibold underline">
            Review conflicts
          </Link>
        </div>
      ) : null}

      {enrichment?.calendarWeekStart ? (
        <Card className="border-[#E5E7EB] bg-white p-4 dark:border-[#2a2a2a] dark:bg-[#161616]">
          <div className="grid gap-3 sm:grid-cols-3">
            <div>
              <p className="text-[11px] font-medium text-[#6b7280] dark:text-slate-400">
                Current calendar week
              </p>
              <p className="mt-1 text-sm font-semibold text-[#111111] dark:text-white">
                {enrichment.calendarWeekStart}
              </p>
            </div>
            <div>
              <p className="text-[11px] font-medium text-[#6b7280] dark:text-slate-400">
                Latest active campaign week
              </p>
              <p className="mt-1 text-sm font-semibold text-[#111111] dark:text-white">
                {currentCampaign?.weekStart ?? "None"}
              </p>
            </div>
            <div>
              <p className="text-[11px] font-medium text-[#6b7280] dark:text-slate-400">
                Overstock campaign capacity
              </p>
              <p className="mt-1 text-sm font-semibold text-[#111111] dark:text-white">
                {currentCampaign
                  ? `${currentCampaign.existingOverstockCount}/${currentCampaign.maxWeeklyOverstockConcepts} used · ${currentCampaign.remainingSlots} remaining`
                  : "No active campaign"}
              </p>
            </div>
          </div>
          {campaignStart && !campaignStart.canStartNewCampaign ? (
            <p className="mt-3 text-xs text-[#6b7280] dark:text-slate-400">
              A campaign already exists for week {campaignStart.targetWeek}.{" "}
              <Link
                href={campaignWorkspaceHref(slug, campaignStart.targetWeek)}
                className="font-semibold text-[#CC2B2B] underline"
              >
                {campaignStart.action === "progress"
                  ? "View progress"
                  : campaignStart.action === "recover"
                    ? "Open recovery"
                    : "View campaign"}
              </Link>
              .
            </p>
          ) : (
            <p className="mt-3 text-xs text-[#6b7280] dark:text-slate-400">
              No campaign exists for the current calendar week{" "}
              {enrichment.calendarWeekStart}. An older campaign awaiting approval
              does not block this week.{" "}
              <Link
                href={`/dashboard/${slug}`}
                className="font-semibold text-[#CC2B2B] underline"
              >
                Open the campaign creation workflow
              </Link>
              .
            </p>
          )}
          {campaignStart &&
          campaignStart.targetWeek !== enrichment.calendarWeekStart ? (
            <p className="mt-2 text-xs text-[#6b7280] dark:text-slate-400">
              Local controlled UAT start target is week {campaignStart.targetWeek}.
            </p>
          ) : null}
        </Card>
      ) : null}

      {/* Full-Lifecycle Overstock Campaign Tracker */}
      {enrichment ? (
        <OverstockQueueReconciliationPanel
          queuedSelections={enrichment.queuedSelections}
          reconciliation={enrichment.reconciliation}
          trackerEntries={enrichment.trackerEntries}
          trackerHistoryEntries={enrichment.trackerHistoryEntries}
          currentCampaign={currentCampaign}
          calendarWeekStart={enrichment.calendarWeekStart}
          maxWeeklyOverstockConcepts={
            enrichment.policy.maxWeeklyOverstockConcepts
          }
          onReconciled={() => router.refresh()}
          onRequestAddToCurrentCampaign={(target) => setPendingAddTarget(target)}
        />
      ) : null}

      {/* Navigation Tabs */}
      <div className="flex flex-wrap items-center gap-2 border-b border-[#E5E7EB] pb-2 dark:border-[#2a2a2a]">
        {(
          [
            {
              id: "recommendations",
              label: `Recommendations (${recommendations.length})`,
              icon: Sparkles,
            },
            {
              id: "inventory",
              label: `Manual Queue & Inventory (${items.length})`,
              icon: Package,
            },
            {
              id: "photos",
              label: `Photo Review (${enrichment?.photoConfirmRequiredCount ?? 0} priority)`,
              icon: Camera,
            },
            {
              id: "performance",
              label: "Performance",
              icon: BarChart3,
            },
          ] as const
        ).map((tab) => {
          const Icon = tab.icon;
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id)}
              className={cn(
                "inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-xs font-semibold transition-colors",
                active
                  ? "bg-[#CC2B2B] text-white"
                  : "text-[#6b7280] hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-[#1f1f1f]"
              )}
            >
              <Icon className="h-3.5 w-3.5" />
              {tab.label}
            </button>
          );
        })}
      </div>

      {/* Tab 1: Recommendations & Marketing Readiness */}
      {activeTab === "recommendations" ? (
        <div className="space-y-6">
          <section className="space-y-3">
            <div className="flex items-center justify-between gap-3">
              <h2 className="text-sm font-semibold uppercase tracking-wider text-[#6b7280] dark:text-slate-400">
                Ready for Marketing ({enrichment?.readyForMarketing?.length ?? 0})
              </h2>
              <span className="text-xs text-[#6b7280] dark:text-slate-400">
                Confirmed active photograph, live overstock eligibility, and no
                queue or campaign block
              </span>
            </div>
            {(enrichment?.readyForMarketing?.length ?? 0) === 0 ? (
              <Card className="border-[#E5E7EB] bg-white px-4 py-6 text-sm text-[#6b7280] dark:border-[#2a2a2a] dark:bg-[#161616] dark:text-slate-400">
                No overstock products currently meet marketing readiness.
              </Card>
            ) : (
              <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
                {(enrichment?.readyForMarketing ?? []).map((product) =>
                  renderReadyProductCard(product)
                )}
              </div>
            )}
          </section>

          {recommendations.length === 0 ? (
            <Card className="border-[#E5E7EB] bg-white px-6 py-12 text-center dark:border-[#2a2a2a] dark:bg-[#161616]">
              <Layers className="mx-auto mb-3 h-8 w-8 text-[#9ca3af]" />
              <p className="text-sm font-medium text-[#111111] dark:text-white">
                No scored overstock recommendations yet
              </p>
              <p className="mx-auto mt-1 max-w-md text-xs text-[#6b7280] dark:text-slate-400">
                Run deterministic overstock analysis to score eligible items
                (35% excess value, 30% velocity, 20% months of cover, 15% excess
                units) and generate AI marketing angles.
              </p>
              <Button
                type="button"
                onClick={handleRunAnalysis}
                disabled={isAnalyzing}
                className="mt-4 bg-[#CC2B2B] text-white hover:bg-[#b02323]"
              >
                {isAnalyzing ? "Analyzing..." : "Run Overstock Analysis"}
              </Button>
            </Card>
          ) : (
            <>
              <section className="space-y-3">
                <div className="flex items-center justify-between">
                  <h2 className="text-sm font-semibold uppercase tracking-wider text-[#6b7280] dark:text-slate-400">
                    Top 3 Recommendations
                  </h2>
                  <span className="text-xs text-[#6b7280] dark:text-slate-400">
                    Deterministic score is kept separate from marketing readiness
                  </span>
                </div>
                <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
                  {topThree.map((rec) => renderRecommendationCard(rec, false))}
                </div>
              </section>

              {alternates.length > 0 ? (
                <section className="space-y-3">
                  <h2 className="text-sm font-semibold uppercase tracking-wider text-[#6b7280] dark:text-slate-400">
                    Alternative Recommendations ({alternates.length})
                  </h2>
                  <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
                    {alternates.map((rec) =>
                      renderRecommendationCard(rec, true)
                    )}
                  </div>
                </section>
              ) : null}
            </>
          )}
        </div>
      ) : null}

      {/* Tab 2: Manual Queue & Full Eligible Inventory */}
      {activeTab === "inventory" ? (
        <Card className="border-[#E5E7EB] bg-white p-4 dark:border-[#2a2a2a] dark:bg-[#161616]">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-3">
              <label className="flex cursor-pointer items-center gap-2 text-xs text-[#374151] dark:text-slate-300">
                <input
                  type="checkbox"
                  checked={onlyOver12}
                  onChange={(e) => setOnlyOver12(e.target.checked)}
                />
                Only &gt; 12 months cover
              </label>
              <span className="text-xs text-[#6b7280] dark:text-slate-400">
                {visibleItems.length} eligible SKUs
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {selectedItems.length > 0 ? (
                <span className="text-xs text-[#374151] dark:text-slate-300">
                  {selectedItems.length} selected (
                  {formatCurrencyJMD(selectedExcessValue)} excess)
                </span>
              ) : null}
              <label className="flex items-center gap-1.5 text-xs text-[#6b7280] dark:text-slate-400">
                Posts
                <input
                  type="number"
                  min={1}
                  max={3}
                  value={postCount}
                  onChange={(e) => setPostCount(Number(e.target.value) || 1)}
                  className="h-8 w-14 rounded border border-[#E5E7EB] bg-white px-2 text-xs dark:border-[#2a2a2a] dark:bg-[#0a0a0a]"
                />
              </label>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={selectedItems.length === 0 || actionsBusy || addingToCurrent}
                onClick={handleQueue}
              >
                Queue for next campaign
              </Button>
              {currentCampaign ? (
                <Button
                  type="button"
                  size="sm"
                  disabled={
                    selectedItems.length !== 1 ||
                    actionsBusy ||
                    addingToCurrent ||
                    currentCampaign.remainingSlots <= 0 ||
                    currentCampaignSkuSet.has(
                      selectedItems[0]?.sku.trim().toUpperCase() ?? ""
                    )
                  }
                  title={
                    selectedItems.length !== 1
                      ? "Select exactly 1 SKU to add a single concept to the current campaign."
                      : currentCampaignSkuSet.has(
                            selectedItems[0].sku.trim().toUpperCase()
                          )
                        ? `${selectedItems[0].sku} is already in latest active campaign week ${currentCampaign.weekStart}.`
                        : currentCampaign.remainingSlots <= 0
                          ? `Weekly overstock limit (${currentCampaign.maxWeeklyOverstockConcepts}) reached for latest active campaign week ${currentCampaign.weekStart}.`
                          : `Generate 1 additional overstock concept for latest active campaign week ${currentCampaign.weekStart} into Gate 1 review.`
                  }
                  onClick={() => {
                    const item = selectedItems[0];
                    if (!item) return;
                    const key = item.sku.trim().toUpperCase();
                    setPendingAddTarget({
                      sku: item.sku,
                      productName: item.product_name,
                      photoReady: Boolean(
                        enrichment?.photoPreviewBySku[key]?.confirmedActive
                      ),
                    });
                  }}
                  className="bg-[#CC2B2B] text-white hover:bg-[#b02323]"
                >
                  <PlusCircle className="mr-1.5 h-3.5 w-3.5" />
                  Add to current campaign
                </Button>
              ) : null}
            </div>
          </div>

          <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow className="border-[#E5E7EB] dark:border-[#2a2a2a]">
                  <TableHead className="w-10">
                    <input
                      type="checkbox"
                      checked={allVisibleSelected}
                      onChange={toggleSelectAll}
                      aria-label="Select all visible overstock items"
                    />
                  </TableHead>
                  <TableHead>SKU / Product</TableHead>
                  <TableHead>Readiness</TableHead>
                  <TableHead className="text-right">Available (Local)</TableHead>
                  <TableHead className="text-right">Total Position</TableHead>
                  <TableHead className="text-right">Cover</TableHead>
                  <TableHead className="text-right">Excess Units</TableHead>
                  <TableHead className="text-right">Excess Value</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {visibleItems.slice(0, 100).map((item) => {
                  const skuKey = item.sku.trim().toUpperCase();
                  const readiness = enrichment?.readinessBySku[skuKey];
                  const totalPos =
                    item.stock_position ?? item.quantity_available;
                  return (
                    <TableRow
                      key={item.sku}
                      className="border-[#E5E7EB] dark:border-[#2a2a2a]"
                    >
                      <TableCell>
                        <input
                          type="checkbox"
                          checked={selected.has(item.sku)}
                          onChange={() => toggleSku(item.sku)}
                          aria-label={`Select ${item.sku}`}
                        />
                      </TableCell>
                      <TableCell>
                        <div className="font-mono text-xs font-semibold text-[#111111] dark:text-white">
                          {item.sku}
                        </div>
                        <div className="max-w-[260px] truncate text-xs text-[#6b7280] dark:text-slate-400">
                          {item.product_name}
                        </div>
                      </TableCell>
                      <TableCell>
                        {readiness ? (
                          <span
                            className={cn(
                              "inline-block rounded-full px-2 py-0.5 text-[10px] font-semibold",
                              readinessBadgeStyle(readiness.state)
                            )}
                            title={readiness.reasons.join(" ")}
                          >
                            {readiness.label}
                          </span>
                        ) : (
                          "—"
                        )}
                      </TableCell>
                      <TableCell className="text-right text-xs font-semibold tabular-nums">
                        {formatNumber(item.quantity_available)}
                      </TableCell>
                      <TableCell className="text-right text-xs tabular-nums text-[#6b7280] dark:text-slate-400">
                        {formatNumber(totalPos)}
                      </TableCell>
                      <TableCell className="text-right">
                        <CoverBadge months={item.months_of_cover} />
                      </TableCell>
                      <TableCell className="text-right text-xs tabular-nums">
                        {formatNumber(item.excess_units)}
                      </TableCell>
                      <TableCell className="text-right text-xs font-medium tabular-nums">
                        {formatCurrencyJMD(item.excess_value_local)}
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </div>
        </Card>
      ) : null}

      {/* Tab 3: Prioritized Overstock Photo Review */}
      {activeTab === "photos" ? (
        <Card className="border-[#E5E7EB] bg-white p-5 dark:border-[#2a2a2a] dark:bg-[#161616]">
          <div className="mb-4">
            <h2 className="text-base font-semibold text-[#111111] dark:text-white">
              Overstock Product Photograph Review
            </h2>
            <p className="mt-1 text-xs text-[#6b7280] dark:text-slate-400">
              Suggested and ambiguous product photographs matching eligible
              overstock SKUs are prioritized below. Visual verification and
              explicit operator confirmation are required — photos are never
              automatically confirmed or activated.
            </p>
          </div>
          <ProductPhotoLibrary
            companySlug={slug}
            initialFilter="overstock_priority"
          />
        </Card>
      ) : null}

      {/* Tab 4: Initial Read-Only Performance Reporting */}
      {activeTab === "performance" && enrichment ? (
        <OverstockPerformancePanel report={enrichment.performanceReport} />
      ) : null}

      <AlertDialog
        open={confirmCampaignStart}
        onOpenChange={setConfirmCampaignStart}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Confirm paid campaign generation</AlertDialogTitle>
            <AlertDialogDescription>
              Start paid campaign generation for week{" "}
              {campaignStart?.targetWeek ?? enrichment?.calendarWeekStart}? This
              begins trend research and concept generation. An older campaign
              awaiting approval stays unchanged.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                void runNow({ confirmed: true });
              }}
            >
              Start generation
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog
        open={pendingGenerateTarget !== null}
        onOpenChange={(open) => {
          if (!open && !generatingAd) {
            setPendingGenerateTarget(null);
          }
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Generate advertisement now?</AlertDialogTitle>
            <AlertDialogDescription asChild>
              <div className="space-y-3 text-sm text-muted-foreground">
                <div className="flex items-start gap-3">
                  <div className="flex h-24 w-24 shrink-0 items-center justify-center overflow-hidden rounded-lg border border-[#E5E7EB] bg-[#f8fafc]">
                    {pendingGenerateTarget?.photoUrl ? (
                      /* eslint-disable-next-line @next/next/no-img-element */
                      <img
                        src={pendingGenerateTarget.photoUrl}
                        alt={pendingGenerateTarget.productName}
                        className="max-h-full max-w-full object-contain p-1"
                      />
                    ) : (
                      <ImageIcon className="h-6 w-6 text-[#9ca3af]" />
                    )}
                  </div>
                  <div>
                    <p className="font-semibold text-foreground">
                      {pendingGenerateTarget?.productName}
                    </p>
                    <p className="font-mono text-xs">
                      {pendingGenerateTarget?.sku}
                    </p>
                    <p className="mt-2 text-xs">
                      The authentic product photograph will be preserved,
                      including appearance, proportions, label, and branding.
                    </p>
                  </div>
                </div>
                <div className="grid gap-2 sm:grid-cols-2">
                  <label className="space-y-1 text-xs">
                    <span className="font-medium text-foreground">Platform</span>
                    <Select
                      value={generatePlatform}
                      onValueChange={(value) => {
                        setGeneratePlatform(value);
                        setGenerateAspectRatio(
                          defaultStandaloneAspectRatio(value)
                        );
                      }}
                      disabled={generatingAd}
                    >
                      <SelectTrigger>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {generatePlatformOptions.map((platform) => (
                          <SelectItem key={platform} value={platform}>
                            {platform === "facebook" ? "Facebook" : "Instagram"}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </label>
                  <label className="space-y-1 text-xs">
                    <span className="font-medium text-foreground">
                      Aspect ratio
                    </span>
                    <Select
                      value={generateAspectRatio}
                      onValueChange={setGenerateAspectRatio}
                      disabled={generatingAd}
                    >
                      <SelectTrigger>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {STANDALONE_AD_ASPECT_RATIOS.map((ratio) => (
                          <SelectItem key={ratio} value={ratio}>
                            {ratio}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </label>
                </div>
                <p>
                  Estimated generation cost:{" "}
                  <strong className="text-foreground">
                    ${STANDALONE_AD_COST_ESTIMATE_USD.total.toFixed(3)}
                  </strong>
                  . Maximum authorized expenditure:{" "}
                  <strong className="text-foreground">
                    $
                    {(
                      enrichment?.maxAuthorizedExpenditureUsd ??
                      STANDALONE_AD_MAX_EXPENDITURE_USD
                    ).toFixed(2)}
                  </strong>
                  . The finished advertisement will be submitted for marketing
                  review and will not be published.
                </p>
                {generatingAd ? (
                  <p className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-950">
                    {generateProgress ??
                      "Generating the advertisement. Please wait..."}
                  </p>
                ) : null}
              </div>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={generatingAd}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              disabled={generatingAd}
              onClick={(event) => {
                event.preventDefault();
                void confirmGenerateAdNow();
              }}
              className="bg-[#CC2B2B] text-white hover:bg-[#b02323]"
            >
              {generatingAd ? "Generating..." : "Confirm & generate ad"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Explicit operator confirmation before paid single-concept addition */}
      <AlertDialog
        open={pendingAddTarget !== null}
        onOpenChange={(open) => {
          if (!open && !addingToCurrent) {
            setPendingAddTarget(null);
          }
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              Add overstock concept to current campaign?
            </AlertDialogTitle>
            <AlertDialogDescription asChild>
              <div className="space-y-2.5 text-sm text-muted-foreground">
                <p>
                  This will generate <strong>1 additional concept</strong> for{" "}
                  <strong className="text-foreground">
                    {pendingAddTarget?.productName} ({pendingAddTarget?.sku})
                  </strong>{" "}
                  and place it into <strong>Gate 1 review</strong> for the
                  current campaign week{" "}
                  <strong className="text-foreground">
                    {currentCampaign?.weekStart}
                  </strong>
                  .
                </p>
                <ul className="list-disc space-y-1 pl-5 text-xs">
                  <li>
                    Uses 1 paid Claude concept generation call (no repeat trend
                    research).
                  </li>
                  <li>
                    Existing concepts, completed advertisements, and active
                    production jobs are left untouched.
                  </li>
                  <li>
                    Weekly overstock slots:{" "}
                    {currentCampaign?.existingOverstockCount ?? 0}/
                    {currentCampaign?.maxWeeklyOverstockConcepts ?? 3} currently
                    used.
                  </li>
                </ul>
                {pendingAddTarget && !pendingAddTarget.photoReady ? (
                  <p className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-950 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200">
                    <strong>Note:</strong> No confirmed active product
                    photograph is currently available for{" "}
                    {pendingAddTarget.sku}. You can still draft the concept now,
                    but production will stay blocked until its photograph is
                    confirmed and activated in Product Photos.
                  </p>
                ) : null}
              </div>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={addingToCurrent}>
              Cancel
            </AlertDialogCancel>
            <AlertDialogAction
              disabled={addingToCurrent}
              onClick={(event) => {
                event.preventDefault();
                void confirmAddToCurrentCampaign();
              }}
              className="bg-[#CC2B2B] text-white hover:bg-[#b02323]"
            >
              {addingToCurrent
                ? "Generating concept..."
                : "Confirm & generate concept"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
