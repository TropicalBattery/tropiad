"use client";

import { format, formatDistanceStrict } from "date-fns";
import { Check, ChevronDown, Circle, History, Loader2, X } from "lucide-react";
import { useEffect, useState } from "react";

import type {
  CampaignProgressView,
  CampaignStageStatus,
} from "@/lib/agents/campaign-progress";
import type { WorkspaceRun } from "@/lib/content/workspace";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export type ScopedCampaignSummary = {
  ideasCount: number;
  readyForReviewCount: number;
  totalCount: number;
  imageCount: number;
  carouselCount: number;
  videoCount: number;
};

type CampaignProgressPanelProps = {
  progress: CampaignProgressView;
  companySlug?: string;
  availableRuns?: WorkspaceRun[];
  scopedSummary?: ScopedCampaignSummary;
  onDismiss: () => void;
  onAuthorizeIdeationRetry?: () => Promise<void> | void;
  onAuthorizeResearchRetry?: () => Promise<void> | void;
  onReviewIdeas?: (runId: string) => void;
  retryBusy?: boolean;
  clientResuming?: boolean;
  connectionDegraded?: boolean;
  connectionMessage?: string | null;
};

function formatClockTime(iso: string | null | undefined): string {
  if (!iso) return "—";
  try {
    return format(new Date(iso), "MMM d, h:mm a");
  } catch {
    return iso;
  }
}

/**
 * Format durations cleanly for operators:
 * - >= 1 hour: "19h 47m"
 * - >= 1 minute: "4m 12s"
 * - < 1 minute: "38s"
 */
export function formatElapsedDuration(ms: number): string {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const mins = Math.floor((totalSeconds % 3600) / 60);
  const secs = totalSeconds % 60;
  if (hours > 0) {
    return mins > 0 ? `${hours}h ${mins}m` : `${hours}h`;
  }
  if (mins > 0) {
    return `${mins}m ${secs.toString().padStart(2, "0")}s`;
  }
  return `${secs}s`;
}

function StageIcon({ status }: { status: CampaignStageStatus }) {
  if (status === "completed") {
    return (
      <span className="flex h-7 w-7 items-center justify-center rounded-full bg-emerald-500/15 text-emerald-700 dark:text-emerald-300">
        <Check className="h-3.5 w-3.5" aria-hidden />
      </span>
    );
  }
  if (status === "failed") {
    return (
      <span className="flex h-7 w-7 items-center justify-center rounded-full bg-tbc-red/15 text-tbc-red">
        <X className="h-3.5 w-3.5" aria-hidden />
      </span>
    );
  }
  if (status === "active") {
    return (
      <span className="flex h-7 w-7 items-center justify-center rounded-full bg-amber-500/15 text-amber-700 dark:text-amber-300">
        <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
      </span>
    );
  }
  return (
    <span className="flex h-7 w-7 items-center justify-center rounded-full bg-muted text-muted-foreground">
      <Circle className="h-3 w-3" aria-hidden />
    </span>
  );
}

function healthLabel(progress: CampaignProgressView): string {
  switch (progress.health) {
    case "awaiting_provider":
      return "Awaiting AI response";
    case "stalled":
      return "No recent backend activity";
    case "failed":
      return "Needs attention";
    case "complete":
      return "Complete";
    default:
      return "In progress";
  }
}

export function CampaignProgressPanel({
  progress,
  companySlug,
  availableRuns = [],
  scopedSummary,
  onDismiss,
  onAuthorizeIdeationRetry,
  onAuthorizeResearchRetry,
  onReviewIdeas,
  retryBusy = false,
  clientResuming = false,
  connectionDegraded = false,
  connectionMessage = null,
}: CampaignProgressPanelProps) {
  const [confirmRetry, setConfirmRetry] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [selectedHistoryRunId, setSelectedHistoryRunId] = useState<string>(
    progress.runId
  );
  const [historicalProgress, setHistoricalProgress] =
    useState<CampaignProgressView | null>(null);
  const [loadingHistory, setLoadingHistory] = useState(false);
  const [, setTick] = useState(0);

  useEffect(() => {
    setSelectedHistoryRunId(progress.runId);
    setHistoricalProgress(null);
  }, [progress.runId]);

  useEffect(() => {
    if (!historyOpen || !companySlug || selectedHistoryRunId === progress.runId) {
      setHistoricalProgress(null);
      return;
    }
    let cancelled = false;
    setLoadingHistory(true);
    void (async () => {
      try {
        const res = await fetch(
          `/api/admin/clients/${companySlug}/campaign?runId=${encodeURIComponent(selectedHistoryRunId)}`,
          { method: "GET", cache: "no-store" }
        );
        if (!res.ok || cancelled) return;
        const body = (await res.json()) as {
          data?: { progress?: CampaignProgressView | null };
        };
        if (!cancelled) {
          setHistoricalProgress(body.data?.progress ?? null);
        }
      } finally {
        if (!cancelled) setLoadingHistory(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [historyOpen, companySlug, selectedHistoryRunId, progress.runId]);

  const isRunning =
    (!progress.terminal || progress.phase === "creative_production") &&
    progress.health !== "complete" &&
    progress.health !== "failed" &&
    progress.health !== "stalled";

  useEffect(() => {
    if (!isRunning && !clientResuming) return;
    const id = window.setInterval(() => setTick((n) => n + 1), 1000);
    return () => window.clearInterval(id);
  }, [isRunning, clientResuming, progress.runId]);

  // Never let later updates/resumes mutate the campaign generation timestamp!
  const generatedAnchor = progress.generationCompletedAt ?? progress.createdAt;
  const generatedRelative = (() => {
    try {
      return formatDistanceStrict(new Date(generatedAnchor), new Date(), {
        addSuffix: true,
      });
    } catch {
      return "recently";
    }
  })();

  const isComplete =
    progress.health === "complete" &&
    progress.phase === "complete" &&
    progress.terminal &&
    !clientResuming;
  const canRetryIdeation =
    Boolean(progress.canAuthorizeIdeationRetry) &&
    Boolean(onAuthorizeIdeationRetry) &&
    !clientResuming;
  const canRetryResearch =
    Boolean(progress.canAuthorizeResearchRetry) &&
    Boolean(onAuthorizeResearchRetry) &&
    !clientResuming;
  const canRetry = canRetryIdeation || canRetryResearch;

  const totalConcepts =
    scopedSummary && scopedSummary.totalCount > 0
      ? scopedSummary.totalCount
      : progress.totalConceptCount || progress.ideaCount;

  const breakdown =
    scopedSummary && scopedSummary.totalCount > 0
      ? {
          image: scopedSummary.imageCount,
          carousel: scopedSummary.carouselCount,
          video: scopedSummary.videoCount,
          total: scopedSummary.totalCount,
        }
      : progress.formatBreakdown;

  const ideasReady =
    scopedSummary !== undefined ? scopedSummary.ideasCount : progress.ideaCount;
  const creativesReady =
    scopedSummary !== undefined
      ? scopedSummary.readyForReviewCount
      : progress.itemCounts.completed;

  const formatBreakdownText =
    breakdown.total > 0
      ? `${breakdown.image} image · ${breakdown.carousel} carousel · ${breakdown.video} video`
      : null;

  const completionSummaryLabel = `${totalConcepts} ${totalConcepts === 1 ? "concept" : "concepts"}${formatBreakdownText ? ` (${formatBreakdownText})` : ""}`;

  const reviewButtonLabel =
    ideasReady > 0
      ? "Review ideas"
      : creativesReady > 0
        ? "Review creatives"
        : "Review";

  const inspectedHistory =
    selectedHistoryRunId === progress.runId
      ? progress
      : historicalProgress ?? progress;

  const activityHistorySection = historyOpen ? (
    <div className="mt-3 space-y-3 border-t border-border-subtle pt-3 text-xs text-muted-foreground">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 font-medium text-foreground">
          <History className="h-3.5 w-3.5 text-muted-foreground" aria-hidden />
          <span>
            Scoped history — Week of {inspectedHistory.weekStart} (run{" "}
            {inspectedHistory.runId.slice(0, 8)})
          </span>
        </div>
        {availableRuns.length > 1 ? (
          <label className="flex items-center gap-1.5 text-xs">
            <span>Campaign:</span>
            <select
              value={selectedHistoryRunId}
              onChange={(e) => setSelectedHistoryRunId(e.target.value)}
              className="rounded-md border border-border-subtle bg-bg-surface px-2 py-1 text-xs text-foreground"
            >
              {availableRuns.map((run) => (
                <option key={run.id} value={run.id}>
                  Week of {run.week_start} ({run.status})
                </option>
              ))}
            </select>
          </label>
        ) : null}
      </div>

      {loadingHistory ? (
        <p className="text-xs text-muted-foreground">Loading campaign history…</p>
      ) : (
        <>
          <dl className="flex flex-wrap gap-x-6 gap-y-1.5">
            <div>
              <dt className="inline text-muted-foreground">Started: </dt>
              <dd className="inline font-medium text-foreground">
                {formatClockTime(inspectedHistory.generationStartedAt)}
              </dd>
            </div>
            {inspectedHistory.generationCompletedAt ? (
              <div>
                <dt className="inline text-muted-foreground">Generated: </dt>
                <dd className="inline font-medium text-foreground">
                  {formatClockTime(inspectedHistory.generationCompletedAt)}
                </dd>
              </div>
            ) : null}
            <div>
              <dt className="inline text-muted-foreground">
                Active processing:{" "}
              </dt>
              <dd className="inline font-medium text-foreground tabular-nums">
                {formatElapsedDuration(
                  inspectedHistory.activeProcessingElapsedMs
                )}
              </dd>
            </div>
            {inspectedHistory.formatBreakdown.total > 0 ? (
              <div>
                <dt className="inline text-muted-foreground">
                  Planned formats:{" "}
                </dt>
                <dd className="inline font-medium text-foreground">
                  {inspectedHistory.formatBreakdown.image} image ·{" "}
                  {inspectedHistory.formatBreakdown.carousel} carousel ·{" "}
                  {inspectedHistory.formatBreakdown.video} video
                </dd>
              </div>
            ) : null}
          </dl>

          {inspectedHistory.technicalDetail ? (
            <div>
              <button
                type="button"
                className="text-xs text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
                onClick={() => setDetailsOpen((open) => !open)}
              >
                {detailsOpen ? "Hide technical details" : "Technical details"}
              </button>
              {detailsOpen ? (
                <p className="mt-1.5 whitespace-pre-wrap break-words rounded-md border border-border-subtle bg-muted/40 px-2.5 py-2 text-xs text-muted-foreground">
                  {inspectedHistory.technicalDetail}
                </p>
              ) : null}
            </div>
          ) : null}

          <ul className="space-y-1.5">
            {inspectedHistory.attemptHistory.length === 0 ? (
              <li className="text-xs text-muted-foreground">
                No steps recorded for this run.
              </li>
            ) : (
              inspectedHistory.attemptHistory.map((item) => (
                <li
                  key={item.id}
                  className="rounded-md border border-border-subtle px-2.5 py-1.5 text-xs"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-medium capitalize text-foreground">
                      {item.stage.replaceAll("_", " ")} · attempt {item.attempt}
                    </span>
                    <span className="text-muted-foreground">
                      <span className="capitalize">{item.status}</span>
                      {item.startedAt
                        ? ` · ${formatClockTime(item.startedAt)}`
                        : ""}
                    </span>
                  </div>
                  {item.userMessage ? (
                    <p className="mt-0.5 text-muted-foreground">
                      {item.userMessage}
                    </p>
                  ) : null}
                </li>
              ))
            )}
          </ul>
        </>
      )}
    </div>
  ) : null;

  // Compact summary once campaign generation completes (and no production is active)
  if (isComplete) {
    return (
      <section
        aria-live="polite"
        className="rounded-xl border border-border-subtle bg-bg-surface px-4 py-3 shadow-sm"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex min-w-0 items-center gap-2.5">
            <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-emerald-500/15 text-emerald-700 dark:text-emerald-300">
              <Check className="h-3.5 w-3.5" aria-hidden />
            </span>
            <p className="text-sm text-foreground">
              <span className="font-medium">
                Week of {progress.weekStart} · Generated {generatedRelative}
              </span>
              <span className="mx-1.5 text-muted-foreground" aria-hidden>
                ·
              </span>
              <span className="text-muted-foreground">
                {completionSummaryLabel}
              </span>
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setHistoryOpen((open) => !open)}
              className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <History className="h-3.5 w-3.5" aria-hidden />
              <span>Campaign history</span>
              <ChevronDown
                className={cn(
                  "h-3.5 w-3.5 transition-transform",
                  historyOpen && "rotate-180"
                )}
                aria-hidden
              />
            </button>
            {onReviewIdeas ? (
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="text-foreground hover:border-foreground/20 hover:bg-muted"
                onClick={() => onReviewIdeas(progress.runId)}
              >
                {reviewButtonLabel}
              </Button>
            ) : null}
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="text-muted-foreground hover:text-foreground"
              onClick={onDismiss}
            >
              Dismiss
            </Button>
          </div>
        </div>

        {activityHistorySection}
      </section>
    );
  }

  // Active campaign generation, active creative production, stalled, or failed panel
  const isErrorState =
    progress.health === "failed" || progress.health === "stalled";
  const phaseLabel =
    progress.health === "stalled"
      ? "Generation stalled"
      : progress.phase === "campaign_ideation"
        ? "Campaign generation"
        : progress.phase === "creative_production"
          ? "Creative production"
          : progress.phase === "failed"
            ? "Generation failed"
            : "Campaign";

  return (
    <section
      aria-live="polite"
      className={cn(
        "rounded-xl border bg-bg-surface px-4 py-3.5 shadow-sm",
        progress.health === "failed"
          ? "border-tbc-red/30"
          : progress.health === "stalled"
            ? "border-amber-500/40"
            : "border-border-subtle"
      )}
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-sm font-semibold text-foreground">
              Week of {progress.weekStart}
            </h3>
            <span className="rounded-full bg-muted px-2 py-0.5 text-xs font-medium text-muted-foreground">
              {phaseLabel}
            </span>
            <span
              className={cn(
                "text-xs",
                isErrorState ? "font-medium text-tbc-red" : "text-muted-foreground"
              )}
            >
              {healthLabel(progress)}
            </span>
          </div>
          <p className="text-sm font-medium text-foreground">
            {progress.currentOperation}
          </p>
          <p className="text-xs text-muted-foreground">{progress.userMessage}</p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {canRetry ? (
            confirmRetry ? (
              <>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={retryBusy || clientResuming}
                  onClick={() => {
                    setConfirmRetry(false);
                    if (canRetryResearch) {
                      void onAuthorizeResearchRetry?.();
                    } else {
                      void onAuthorizeIdeationRetry?.();
                    }
                  }}
                >
                  {retryBusy || clientResuming
                    ? "Resuming…"
                    : canRetryResearch
                      ? "Confirm research retry"
                      : "Confirm ideation retry"}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  disabled={retryBusy}
                  onClick={() => setConfirmRetry(false)}
                >
                  Cancel
                </Button>
              </>
            ) : (
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={retryBusy || clientResuming}
                onClick={() => setConfirmRetry(true)}
              >
                {canRetryResearch
                  ? progress.health === "stalled"
                    ? "Resume research"
                    : "Retry research"
                  : progress.health === "stalled"
                    ? "Resume ideation"
                    : "Retry failed stage"}
              </Button>
            )
          ) : null}
          {progress.terminal && !clientResuming ? (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="text-muted-foreground hover:text-foreground"
              onClick={onDismiss}
            >
              Dismiss
            </Button>
          ) : null}
        </div>
      </div>

      {connectionDegraded && connectionMessage ? (
        <p className="mt-2 rounded-md border border-amber-500/30 bg-amber-500/10 px-2.5 py-1.5 text-xs text-amber-800 dark:text-amber-200">
          {connectionMessage}
        </p>
      ) : null}

      {confirmRetry ? (
        <p className="mt-2 text-xs text-muted-foreground">
          {canRetryResearch
            ? "Authorizes one trend research retry on this existing campaign without creating a new campaign. Prior attempt history and expenditure records are kept."
            : "Authorizes one ideation retry under the remaining campaign budget. Research stays completed. Prior spend and attempt history are kept."}
        </p>
      ) : null}

      {progress.phase === "campaign_ideation" || progress.phase === "failed" ? (
        <ol className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-4">
          {progress.stages.map((stage, index) => (
            <li key={stage.key} className="relative min-w-0">
              {index < progress.stages.length - 1 ? (
                <span
                  aria-hidden
                  className="absolute left-[calc(50%+14px)] right-[-8px] top-3.5 hidden h-px bg-border-subtle sm:block"
                />
              ) : null}
              <div className="relative z-[1] flex flex-col items-center gap-1.5 text-center">
                <StageIcon status={stage.status} />
                <p className="text-xs font-medium text-foreground">
                  {stage.label}
                </p>
                <p className="line-clamp-2 text-xs text-muted-foreground">
                  {stage.description}
                </p>
              </div>
            </li>
          ))}
        </ol>
      ) : null}

      <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-border-subtle pt-2.5 text-xs text-muted-foreground">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
          <span>
            Started{" "}
            <strong className="font-medium text-foreground">
              {formatClockTime(
                progress.activeOperationStartedAt ?? progress.generationStartedAt
              )}
            </strong>
          </span>
          <span className="tabular-nums">
            Active processing{" "}
            <strong className="font-medium text-foreground">
              {formatElapsedDuration(progress.activeProcessingElapsedMs)}
            </strong>
          </span>
          {totalConcepts > 0 ? (
            <span>
              Pending: {progress.itemCounts.pendingApproval} · Processing:{" "}
              {progress.itemCounts.processing} · Completed:{" "}
              {progress.itemCounts.completed}
              {progress.itemCounts.held > 0
                ? ` · Held: ${progress.itemCounts.held}`
                : ""}
              {progress.itemCounts.failed > 0
                ? ` · Failed: ${progress.itemCounts.failed}`
                : ""}
            </span>
          ) : null}
        </div>
        <button
          type="button"
          className="inline-flex items-center gap-1 text-xs text-muted-foreground transition-colors hover:text-foreground"
          onClick={() => setHistoryOpen((open) => !open)}
        >
          <History className="h-3.5 w-3.5" aria-hidden />
          <span>
            {historyOpen ? "Hide campaign history" : "Campaign history"}
          </span>
          <ChevronDown
            className={cn(
              "h-3.5 w-3.5 transition-transform",
              historyOpen && "rotate-180"
            )}
            aria-hidden
          />
        </button>
      </div>

      {activityHistorySection}
    </section>
  );
}
