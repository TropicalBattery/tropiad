"use client";

import Link from "next/link";
import {
  AlertTriangle,
  ArrowUpRight,
  Camera,
  CheckCircle2,
  Layers,
  Loader2,
  PlusCircle,
  Trash2,
} from "lucide-react";
import { useMemo, useState } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import type {
  QueueReconciliationItem,
  QueueSelectionRecord,
} from "@/lib/overstock/queue";
import type {
  OverstockTrackerEntry,
  OverstockTrackerLifecycleStatus,
  OverstockTrackerPhotoReadiness,
} from "@/lib/overstock/tracker";
import { cn } from "@/lib/utils";

export type CurrentActiveCampaignInfo = {
  runId: string;
  weekStart: string;
  status: string;
  existingOverstockCount: number;
  maxWeeklyOverstockConcepts: number;
  remainingSlots: number;
  existingSkus: string[];
};

type Props = {
  queuedSelections: QueueSelectionRecord[];
  reconciliation: QueueReconciliationItem[];
  trackerEntries?: OverstockTrackerEntry[];
  trackerHistoryEntries?: OverstockTrackerEntry[];
  currentCampaign?: CurrentActiveCampaignInfo | null;
  calendarWeekStart?: string;
  maxWeeklyOverstockConcepts: number;
  onReconciled: () => void;
  onRequestAddToCurrentCampaign?: (target: {
    sku: string;
    productName: string;
    selectionId?: string;
    recommendationId?: string;
    photoReady: boolean;
  }) => void;
};

type FilterBucket = "all" | "queued" | "active" | "published" | "closed";

function lifecycleBadgeClass(status: OverstockTrackerLifecycleStatus): string {
  switch (status) {
    case "published":
      return "bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300";
    case "approved":
    case "scheduled":
      return "bg-teal-100 text-teal-800 dark:bg-teal-950 dark:text-teal-300";
    case "ready_for_review":
      return "bg-indigo-100 text-indigo-800 dark:bg-indigo-950 dark:text-indigo-300";
    case "in_production":
    case "added_to_campaign":
    case "awaiting_approval":
      return "bg-sky-100 text-sky-800 dark:bg-sky-950 dark:text-sky-300";
    case "photo_required":
      return "bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-300";
    case "queued":
      return "bg-slate-100 text-slate-800 dark:bg-[#222] dark:text-slate-200";
    case "failed_or_rejected":
      return "bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-300";
    case "expired_or_cancelled":
    default:
      return "bg-slate-100 text-slate-500 dark:bg-[#1f1f1f] dark:text-slate-400";
  }
}

function photoBadgeClass(status: OverstockTrackerPhotoReadiness): string {
  switch (status) {
    case "ready":
      return "bg-emerald-50 text-emerald-800 border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-900";
    case "linkable":
      return "bg-teal-50 text-teal-800 border-teal-200 dark:bg-teal-950/40 dark:text-teal-300 dark:border-teal-900";
    case "inactive":
    case "awaiting_confirmation":
    case "photo_required":
    default:
      return "bg-amber-50 text-amber-900 border-amber-200 dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-900";
  }
}

function matchesBucket(
  entry: OverstockTrackerEntry,
  bucket: FilterBucket
): boolean {
  if (bucket === "all") return true;
  if (bucket === "queued") {
    return (
      entry.rawSelectionStatus === "queued" ||
      entry.lifecycleStatus === "queued"
    );
  }
  if (bucket === "active") {
    return (
      (entry.postId !== null ||
        entry.lifecycleStatus === "added_to_campaign") &&
      entry.lifecycleStatus !== "published" &&
      entry.lifecycleStatus !== "failed_or_rejected" &&
      entry.lifecycleStatus !== "expired_or_cancelled"
    );
  }
  if (bucket === "published") {
    return entry.lifecycleStatus === "published";
  }
  return (
    entry.lifecycleStatus === "failed_or_rejected" ||
    entry.lifecycleStatus === "expired_or_cancelled"
  );
}

export function OverstockQueueReconciliationPanel({
  queuedSelections,
  reconciliation,
  trackerEntries = [],
  trackerHistoryEntries = [],
  currentCampaign = null,
  calendarWeekStart,
  maxWeeklyOverstockConcepts,
  onReconciled,
  onRequestAddToCurrentCampaign,
}: Props) {
  const [busyId, setBusyId] = useState<string | null>(null);
  const [bucket, setBucket] = useState<FilterBucket>("all");
  const [showHistory, setShowHistory] = useState(false);

  const counts = useMemo(() => {
    let queuedCount = 0;
    let activeCount = 0;
    let publishedCount = 0;
    let closedCount = 0;
    for (const entry of trackerEntries) {
      if (matchesBucket(entry, "queued")) queuedCount += 1;
      if (matchesBucket(entry, "active")) activeCount += 1;
      if (matchesBucket(entry, "published")) publishedCount += 1;
      if (matchesBucket(entry, "closed")) closedCount += 1;
    }
    return {
      all: trackerEntries.length,
      queued: queuedCount,
      active: activeCount,
      published: publishedCount,
      closed: closedCount,
    };
  }, [trackerEntries]);

  const visibleEntries = useMemo(
    () => trackerEntries.filter((entry) => matchesBucket(entry, bucket)),
    [trackerEntries, bucket]
  );

  if (trackerEntries.length === 0 && queuedSelections.length === 0) {
    return null;
  }

  const duplicateItems = reconciliation.filter(
    (item) => item.recommendedAction === "supersede_duplicate"
  );
  const expiredItems = reconciliation.filter(
    (item) => item.recommendedAction === "expire"
  );

  async function runReconcileAction(
    selectionId: string,
    action: "supersede_duplicate" | "cancel" | "expire" | "reprioritize",
    extra?: { supersededById?: string; priority?: number }
  ) {
    setBusyId(selectionId);
    try {
      const response = await fetch("/api/overstock/reconcile", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          selectionId,
          action,
          ...extra,
        }),
      });
      const payload = (await response.json()) as {
        data: unknown;
        error: string | null;
      };
      if (!response.ok || payload.error) {
        throw new Error(payload.error ?? "Reconciliation action failed.");
      }
      toast.success(
        action === "supersede_duplicate"
          ? "Duplicate selection superseded."
          : action === "expire"
            ? "Selection marked expired."
            : action === "cancel"
              ? "Selection cancelled."
              : "Selection priority updated."
      );
      onReconciled();
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : "Reconciliation failed."
      );
    } finally {
      setBusyId(null);
    }
  }

  return (
    <Card className="border-[#E5E7EB] bg-white p-5 dark:border-[#2a2a2a] dark:bg-[#161616]">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-2.5">
          <Layers className="mt-0.5 h-5 w-5 shrink-0 text-[#CC2B2B]" />
          <div>
            <h3 className="text-sm font-semibold text-[#111111] dark:text-white">
              Overstock Campaign Tracker ({trackerEntries.length} tracked ·{" "}
              {queuedSelections.length} queued · {counts.active} active)
            </h3>
            <p className="mt-0.5 text-xs text-[#6b7280] dark:text-slate-400">
              One current status per SKU. Historical queue, campaign, and
              reconciliation records stay available separately. Up to{" "}
              <strong>{maxWeeklyOverstockConcepts}</strong> overstock concepts
              per weekly campaign
              {calendarWeekStart
                ? ` · Calendar week ${calendarWeekStart}`
                : ""}
              {currentCampaign
                ? ` · Latest active campaign week ${currentCampaign.weekStart}: ${currentCampaign.existingOverstockCount}/${currentCampaign.maxWeeklyOverstockConcepts} used`
                : ""}
              .
            </p>
          </div>
        </div>
        {duplicateItems.length > 0 || expiredItems.length > 0 ? (
          <span className="inline-flex items-center gap-1.5 rounded-full bg-amber-100 px-3 py-1 text-xs font-semibold text-amber-900 dark:bg-amber-950 dark:text-amber-300">
            <AlertTriangle className="h-3.5 w-3.5" />
            {duplicateItems.length} duplicate · {expiredItems.length} expired
            awaiting review
          </span>
        ) : (
          <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-100 px-3 py-1 text-xs font-semibold text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300">
            <CheckCircle2 className="h-3.5 w-3.5" />
            Queue clean
          </span>
        )}
      </div>

      {/* Lifecycle filter pills */}
      <div className="mt-3 flex flex-wrap items-center gap-1.5">
        {(
          [
            { id: "all", label: `All (${counts.all})` },
            { id: "queued", label: `Queued (${counts.queued})` },
            { id: "active", label: `In Campaign (${counts.active})` },
            { id: "published", label: `Published (${counts.published})` },
            { id: "closed", label: `Closed / Expired (${counts.closed})` },
          ] as const
        ).map((pill) => (
          <button
            key={pill.id}
            type="button"
            onClick={() => setBucket(pill.id)}
            className={cn(
              "rounded-full px-2.5 py-1 text-xs font-medium transition-colors",
              bucket === pill.id
                ? "bg-[#111111] text-white dark:bg-white dark:text-[#111111]"
                : "bg-slate-100 text-[#6b7280] hover:bg-slate-200 dark:bg-[#222] dark:text-slate-300"
            )}
          >
            {pill.label}
          </button>
        ))}
      </div>

      {duplicateItems.length > 0 ? (
        <div className="mt-3 rounded-lg border border-amber-200 bg-amber-50/80 px-3.5 py-2.5 text-xs text-amber-900 dark:border-amber-900/50 dark:bg-amber-950/30 dark:text-amber-200">
          <strong>Operator Reconciliation Available:</strong>{" "}
          {duplicateItems.length} redundant duplicate selection row(s) detected
          in the queue. Supersede or cancel redundant rows after review.
        </div>
      ) : null}

      <div className="mt-4 divide-y divide-[#E5E7EB] rounded-lg border border-[#E5E7EB] dark:divide-[#2a2a2a] dark:border-[#2a2a2a]">
        {visibleEntries.length === 0 ? (
          <div className="px-4 py-6 text-center text-xs text-[#6b7280] dark:text-slate-400">
            No overstock items in this lifecycle stage.
          </div>
        ) : (
          visibleEntries.map((entry) => {
            const isQueued = entry.rawSelectionStatus === "queued";
            const isBusy =
              entry.selectionId !== null && busyId === entry.selectionId;

            return (
              <div
                key={entry.id}
                className="flex flex-wrap items-center justify-between gap-3 px-3.5 py-3 text-xs"
              >
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-semibold text-[#111111] dark:text-white">
                      {entry.productName}
                    </span>
                    <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[11px] font-semibold text-slate-700 dark:bg-[#222] dark:text-slate-200">
                      {entry.sku}
                    </span>
                    <span
                      className={cn(
                        "rounded-full px-2 py-0.5 text-[10px] font-semibold",
                        lifecycleBadgeClass(entry.lifecycleStatus)
                      )}
                    >
                      {entry.lifecycleLabel}
                    </span>
                    {!(
                      entry.lifecycleStatus === "photo_required" &&
                      entry.photoReadiness === "photo_required"
                    ) ? (
                      <span
                        className={cn(
                          "rounded-full border px-2 py-0.5 text-[10px] font-medium",
                          photoBadgeClass(entry.photoReadiness)
                        )}
                      >
                        {entry.photoReadinessLabel}
                      </span>
                    ) : null}
                    {entry.campaignWeek ? (
                      <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium text-slate-700 dark:bg-[#222] dark:text-slate-300">
                        Week {entry.campaignWeek}
                      </span>
                    ) : null}
                    {entry.opportunityScore != null ? (
                      <span className="text-[11px] font-medium text-emerald-700 dark:text-emerald-400">
                        Score {Math.round(entry.opportunityScore)}/100
                      </span>
                    ) : null}
                    {entry.isRedundantDuplicate ? (
                      <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold uppercase text-amber-900 dark:bg-amber-950 dark:text-amber-300">
                        Redundant duplicate
                      </span>
                    ) : null}
                    {entry.isExpired ? (
                      <span className="rounded bg-red-100 px-1.5 py-0.5 text-[10px] font-semibold uppercase text-red-800 dark:bg-red-950 dark:text-red-300">
                        Expired (&gt;7d)
                      </span>
                    ) : null}
                  </div>
                  <p className="text-[11px] text-[#6b7280] dark:text-slate-400">
                    Content status:{" "}
                    <span className="font-medium text-[#374151] dark:text-slate-200">
                      {entry.contentStatusLabel}
                    </span>
                    {" · "}
                    Recorded{" "}
                    {new Intl.DateTimeFormat("en-US", {
                      month: "short",
                      day: "numeric",
                      year: "numeric",
                      timeZone: "America/Jamaica",
                    }).format(new Date(entry.createdAt))}
                    {entry.createdByEmail ? ` by ${entry.createdByEmail}` : ""}
                    {entry.reconciliationNote
                      ? ` · ${entry.reconciliationNote}`
                      : ""}
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {entry.workspaceHref ? (
                    <Button
                      asChild
                      size="sm"
                      variant="outline"
                      className="h-7 text-xs"
                    >
                      <Link href={entry.workspaceHref}>
                        Open in Workspace
                        <ArrowUpRight className="ml-1 h-3 w-3" />
                      </Link>
                    </Button>
                  ) : null}

                  {entry.photoReadiness !== "ready" &&
                  entry.photoReadiness !== "linkable" ? (
                    <Button
                      asChild
                      size="sm"
                      variant="outline"
                      className="h-7 border-amber-300 text-xs text-amber-900 hover:bg-amber-50 dark:border-amber-800 dark:text-amber-300"
                    >
                      <Link href={entry.photosHref}>
                        <Camera className="mr-1 h-3 w-3" />
                        Review Photos
                      </Link>
                    </Button>
                  ) : null}

                  {isQueued &&
                  entry.canAddToCurrentCampaign &&
                  onRequestAddToCurrentCampaign &&
                  currentCampaign ? (
                    <Button
                      type="button"
                      size="sm"
                      disabled={isBusy}
                      onClick={() =>
                        onRequestAddToCurrentCampaign({
                          sku: entry.sku,
                          productName: entry.productName,
                          selectionId: entry.selectionId ?? undefined,
                          recommendationId:
                            entry.recommendationId ?? undefined,
                          photoReady:
                            entry.photoReadiness === "ready" ||
                            entry.photoReadiness === "linkable",
                        })
                      }
                      className="h-7 bg-[#CC2B2B] text-xs text-white hover:bg-[#b02323]"
                    >
                      <PlusCircle className="mr-1 h-3 w-3" />
                      Add to current campaign
                    </Button>
                  ) : null}

                  {isQueued && entry.selectionId && entry.isRedundantDuplicate ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={isBusy}
                      onClick={() =>
                        void runReconcileAction(
                          entry.selectionId!,
                          "supersede_duplicate",
                          {
                            supersededById: entry.duplicateOfId ?? undefined,
                          }
                        )
                      }
                      className="h-7 border-amber-300 text-xs text-amber-900 hover:bg-amber-50 dark:border-amber-800 dark:text-amber-300"
                    >
                      {isBusy ? (
                        <Loader2 className="mr-1 h-3 w-3 animate-spin" />
                      ) : null}
                      Supersede duplicate
                    </Button>
                  ) : null}

                  {isQueued && entry.selectionId && entry.isExpired ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={isBusy}
                      onClick={() =>
                        void runReconcileAction(entry.selectionId!, "expire")
                      }
                      className="h-7 border-red-300 text-xs text-red-800 hover:bg-red-50 dark:border-red-800 dark:text-red-300"
                    >
                      Mark expired
                    </Button>
                  ) : null}

                  {isQueued && entry.selectionId ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      disabled={isBusy}
                      onClick={() =>
                        void runReconcileAction(entry.selectionId!, "cancel")
                      }
                      className="h-7 text-xs text-[#6b7280] hover:text-red-600 dark:text-slate-400"
                    >
                      {isBusy ? (
                        <Loader2 className="mr-1 h-3 w-3 animate-spin" />
                      ) : (
                        <Trash2 className="mr-1 h-3 w-3" />
                      )}
                      Cancel
                    </Button>
                  ) : null}
                </div>
              </div>
            );
          })
        )}
      </div>

      {trackerHistoryEntries.length > 0 ? (
        <div className="mt-4">
          <button
            type="button"
            onClick={() => setShowHistory((open) => !open)}
            className="text-xs font-semibold text-[#CC2B2B] underline"
          >
            {showHistory
              ? "Hide historical records"
              : `Show historical records (${trackerHistoryEntries.length})`}
          </button>
          {showHistory ? (
            <div className="mt-3 divide-y divide-[#E5E7EB] rounded-lg border border-[#E5E7EB] dark:divide-[#2a2a2a] dark:border-[#2a2a2a]">
              {trackerHistoryEntries.map((entry) => {
                const isQueued = entry.rawSelectionStatus === "queued";
                const isBusy =
                  entry.selectionId !== null && busyId === entry.selectionId;
                return (
                  <div
                    key={`history-${entry.id}`}
                    className="flex flex-wrap items-center justify-between gap-3 px-3.5 py-3 text-xs"
                  >
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-semibold text-[#111111] dark:text-white">
                          {entry.productName}
                        </span>
                        <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[11px] font-semibold text-slate-700 dark:bg-[#222] dark:text-slate-200">
                          {entry.sku}
                        </span>
                        <span
                          className={cn(
                            "rounded-full px-2 py-0.5 text-[10px] font-semibold",
                            lifecycleBadgeClass(entry.lifecycleStatus)
                          )}
                        >
                          {entry.lifecycleLabel}
                        </span>
                        {entry.campaignWeek ? (
                          <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium text-slate-700 dark:bg-[#222] dark:text-slate-300">
                            Week {entry.campaignWeek}
                          </span>
                        ) : null}
                        {entry.isRedundantDuplicate ? (
                          <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold uppercase text-amber-900 dark:bg-amber-950 dark:text-amber-300">
                            Redundant duplicate
                          </span>
                        ) : null}
                      </div>
                      <p className="text-[11px] text-[#6b7280] dark:text-slate-400">
                        Historical record · {entry.contentStatusLabel}
                        {entry.reconciliationNote
                          ? ` · ${entry.reconciliationNote}`
                          : ""}
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      {entry.workspaceHref ? (
                        <Button
                          asChild
                          size="sm"
                          variant="outline"
                          className="h-7 text-xs"
                        >
                          <Link href={entry.workspaceHref}>
                            Open in Workspace
                            <ArrowUpRight className="ml-1 h-3 w-3" />
                          </Link>
                        </Button>
                      ) : null}
                      {isQueued &&
                      entry.selectionId &&
                      entry.isRedundantDuplicate ? (
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          disabled={isBusy}
                          onClick={() =>
                            void runReconcileAction(
                              entry.selectionId!,
                              "supersede_duplicate",
                              {
                                supersededById:
                                  entry.duplicateOfId ?? undefined,
                              }
                            )
                          }
                          className="h-7 border-amber-300 text-xs text-amber-900 hover:bg-amber-50 dark:border-amber-800 dark:text-amber-300"
                        >
                          Supersede duplicate
                        </Button>
                      ) : null}
                      {isQueued && entry.selectionId ? (
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          disabled={isBusy}
                          onClick={() =>
                            void runReconcileAction(
                              entry.selectionId!,
                              "cancel"
                            )
                          }
                          className="h-7 text-xs text-[#6b7280] hover:text-red-600 dark:text-slate-400"
                        >
                          Cancel
                        </Button>
                      ) : null}
                    </div>
                  </div>
                );
              })}
            </div>
          ) : null}
        </div>
      ) : null}
    </Card>
  );
}
