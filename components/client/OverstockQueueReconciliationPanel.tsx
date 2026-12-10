"use client";

import { AlertTriangle, CheckCircle2, Layers, Loader2, Trash2 } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import type {
  QueueReconciliationItem,
  QueueSelectionRecord,
} from "@/lib/overstock/queue";

type Props = {
  queuedSelections: QueueSelectionRecord[];
  reconciliation: QueueReconciliationItem[];
  maxWeeklyOverstockConcepts: number;
  onReconciled: () => void;
};

export function OverstockQueueReconciliationPanel({
  queuedSelections,
  reconciliation,
  maxWeeklyOverstockConcepts,
  onReconciled,
}: Props) {
  const [busyId, setBusyId] = useState<string | null>(null);

  if (queuedSelections.length === 0) {
    return null;
  }

  const reconById = new Map(reconciliation.map((item) => [item.id, item]));
  const duplicateItems = reconciliation.filter(
    (item) => item.recommendedAction === "supersede_duplicate"
  );
  const expiredItems = reconciliation.filter(
    (item) => item.recommendedAction === "expire"
  );
  const uniqueSkus = Array.from(
    new Set(
      queuedSelections.flatMap((row) =>
        row.skus.map((s) => s.trim().toUpperCase())
      )
    )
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
              Queued Overstock Selections ({queuedSelections.length} queued ·{" "}
              {uniqueSkus.length} unique SKU{uniqueSkus.length === 1 ? "" : "s"})
            </h3>
            <p className="mt-0.5 text-xs text-[#6b7280] dark:text-slate-400">
              All eligible queued selections are evaluated deterministically by
              priority, opportunity score, and queue time. Up to{" "}
              <strong>{maxWeeklyOverstockConcepts}</strong> additional overstock
              concepts are added per weekly campaign; remaining eligible items
              carry forward automatically.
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

      {duplicateItems.length > 0 ? (
        <div className="mt-3 rounded-lg border border-amber-200 bg-amber-50/80 px-3.5 py-2.5 text-xs text-amber-900 dark:border-amber-900/50 dark:bg-amber-950/30 dark:text-amber-200">
          <strong>Operator Reconciliation Available:</strong>{" "}
          {duplicateItems.length} redundant duplicate selection row(s) detected
          in the production queue. Runtime deduplication protects weekly
          campaigns automatically; use the actions below to supersede or cancel
          redundant rows after review.
        </div>
      ) : null}

      <div className="mt-4 divide-y divide-[#E5E7EB] rounded-lg border border-[#E5E7EB] dark:divide-[#2a2a2a] dark:border-[#2a2a2a]">
        {queuedSelections.map((row, idx) => {
          const recon = reconById.get(row.id);
          const isRedundant = recon?.recommendedAction === "supersede_duplicate";
          const isExpired = recon?.recommendedAction === "expire";
          const isBusy = busyId === row.id;

          return (
            <div
              key={row.id}
              className="flex flex-wrap items-center justify-between gap-3 px-3.5 py-2.5 text-xs"
            >
              <div className="min-w-0 space-y-0.5">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[11px] font-semibold text-slate-700 dark:bg-[#222] dark:text-slate-200">
                    #{idx + 1} · P{row.priority ?? 100}
                  </span>
                  <span className="font-mono font-semibold text-[#111111] dark:text-white">
                    {row.skus.join(", ")}
                  </span>
                  <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] uppercase text-[#6b7280] dark:bg-[#222] dark:text-slate-400">
                    {row.source_type}
                  </span>
                  {row.opportunity_score != null ? (
                    <span className="text-[11px] font-medium text-emerald-700 dark:text-emerald-400">
                      Score {row.opportunity_score}/100
                    </span>
                  ) : null}
                  {isRedundant ? (
                    <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold uppercase text-amber-900 dark:bg-amber-950 dark:text-amber-300">
                      Redundant duplicate
                    </span>
                  ) : null}
                  {isExpired ? (
                    <span className="rounded bg-red-100 px-1.5 py-0.5 text-[10px] font-semibold uppercase text-red-800 dark:bg-red-950 dark:text-red-300">
                      Expired (&gt;7d)
                    </span>
                  ) : null}
                </div>
                <p className="text-[11px] text-[#6b7280] dark:text-slate-400">
                  Queued{" "}
                  {new Intl.DateTimeFormat("en-US", {
                    month: "short",
                    day: "numeric",
                    year: "numeric",
                    hour: "numeric",
                    minute: "2-digit",
                    timeZone: "America/Jamaica",
                  }).format(new Date(row.created_at))}
                  {row.created_by_email ? ` by ${row.created_by_email}` : ""} ·{" "}
                  {row.post_count} post{row.post_count === 1 ? "" : "s"}
                  {recon?.note ? ` · ${recon.note}` : ""}
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {isRedundant ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={isBusy}
                    onClick={() =>
                      void runReconcileAction(row.id, "supersede_duplicate", {
                        supersededById: recon?.duplicateOfId ?? undefined,
                      })
                    }
                    className="h-7 border-amber-300 text-xs text-amber-900 hover:bg-amber-50 dark:border-amber-800 dark:text-amber-300"
                  >
                    {isBusy ? (
                      <Loader2 className="mr-1 h-3 w-3 animate-spin" />
                    ) : null}
                    Supersede duplicate
                  </Button>
                ) : null}
                {isExpired ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={isBusy}
                    onClick={() => void runReconcileAction(row.id, "expire")}
                    className="h-7 border-red-300 text-xs text-red-800 hover:bg-red-50 dark:border-red-800 dark:text-red-300"
                  >
                    Mark expired
                  </Button>
                ) : null}
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  disabled={isBusy}
                  onClick={() => void runReconcileAction(row.id, "cancel")}
                  className="h-7 text-xs text-[#6b7280] hover:text-red-600 dark:text-slate-400"
                >
                  {isBusy ? (
                    <Loader2 className="mr-1 h-3 w-3 animate-spin" />
                  ) : (
                    <Trash2 className="mr-1 h-3 w-3" />
                  )}
                  Cancel
                </Button>
              </div>
            </div>
          );
        })}
      </div>
    </Card>
  );
}
