"use client";

import { formatDistanceStrict } from "date-fns";
import {
  AlertTriangle,
  CheckCircle2,
  Circle,
  Loader2,
  RefreshCw,
  WifiOff,
  XCircle,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";

import type {
  ContentUxStatus,
  ContentUxStatusView,
} from "@/lib/content/status";
import {
  buildProductionProgressSnapshot,
  type PostWithProductionState,
  type ProductionProgressSnapshot,
  type ProductionStage,
  type VideoExpenditureSummary,
  type VideoRenderJobSnapshot,
} from "@/lib/production/progress";
import { cn } from "@/lib/utils";

export type ProductionProgressUpdatePayload = {
  snapshot: ProductionProgressSnapshot;
  ux: ContentUxStatusView | null;
  job: VideoRenderJobSnapshot | null;
  engine: string | null;
  metrics: Record<string, unknown> | null;
  connectionInterrupted: boolean;
};

type ProductionProgressProps = {
  post: PostWithProductionState;
  uxStatus: ContentUxStatus;
  demoMode?: boolean;
  onProgressUpdate?: (payload: ProductionProgressUpdatePayload) => void;
};

type PreviousAttemptItem = {
  id: string;
  state: string | null;
  engine: string | null;
  attemptCount?: number | null;
  createdAt: string | null;
  updatedAt?: string | null;
  errorMessage: string | null;
  actualKieCredits: number | null;
};

function formatElapsed(ms: number | null): string {
  if (ms == null) return "—";
  const seconds = Math.max(0, Math.floor(ms / 1000));
  const mins = Math.floor(seconds / 60);
  const rem = seconds % 60;
  if (mins <= 0) return `${rem}s`;
  return `${mins}m ${rem.toString().padStart(2, "0")}s`;
}

function healthTone(
  health: ProductionProgressSnapshot["health"],
  interrupted: boolean
): string {
  if (interrupted) {
    return "text-amber-700 dark:text-amber-300";
  }
  switch (health) {
    case "active":
      return "text-amber-700 dark:text-amber-300";
    case "stalled":
    case "failed":
      return "text-tbc-red";
    case "complete":
      return "text-emerald-700 dark:text-emerald-300";
    case "paused":
      return "text-text-muted";
    default:
      return "text-text-primary";
  }
}

function healthLabel(
  health: ProductionProgressSnapshot["health"],
  interrupted: boolean
): string {
  if (interrupted) {
    return "In production — connection interrupted";
  }
  switch (health) {
    case "active":
      return "In production";
    case "queued":
      return "Queued";
    case "stalled":
      return "Production stalled";
    case "failed":
      return "Failed";
    case "complete":
      return "Ready for review";
    case "paused":
      return "Paused";
    default:
      return health;
  }
}

function stageStatusText(
  stage: ProductionStage,
  health: ProductionProgressSnapshot["health"]
): string {
  const status =
    stage.status ??
    (stage.complete ? "completed" : stage.active ? "processing" : "pending");
  if (status === "failed") return "Failed";
  if (status === "completed") return "Completed";
  if (status === "processing") {
    return health === "stalled" ? "Stalled" : "Processing";
  }
  return "Pending";
}

function StageStatusIcon({ stage }: { stage: ProductionStage }) {
  const status =
    stage.status ??
    (stage.complete ? "completed" : stage.active ? "processing" : "pending");
  if (status === "completed") {
    return (
      <CheckCircle2
        className="h-3.5 w-3.5 shrink-0 text-emerald-600 dark:text-emerald-400"
        aria-hidden
      />
    );
  }
  if (status === "failed") {
    return <XCircle className="h-3.5 w-3.5 shrink-0 text-tbc-red" aria-hidden />;
  }
  if (status === "processing") {
    return (
      <Loader2
        className="h-3.5 w-3.5 shrink-0 animate-spin text-amber-600 dark:text-amber-400"
        aria-hidden
      />
    );
  }
  return (
    <Circle
      className="h-3 w-3 shrink-0 text-border-subtle"
      aria-hidden
    />
  );
}

function ExpenditurePanel({
  expenditure,
}: {
  expenditure: VideoExpenditureSummary;
}) {
  return (
    <div className="rounded-lg border border-border-subtle bg-muted/20 p-2.5 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2 pb-1.5">
        <span className="font-medium text-text-primary">
          Kie.ai credit expenditure
        </span>
        <span className="tabular-nums text-text-muted">
          Clips: {expenditure.completedClips}/{expenditure.totalClips}
        </span>
      </div>
      <dl className="grid grid-cols-2 gap-x-3 gap-y-1.5 sm:grid-cols-4">
        <div>
          <dt className="text-text-muted">Estimated</dt>
          <dd className="font-medium tabular-nums text-text-primary">
            {expenditure.estimatedCredits} cr
          </dd>
        </div>
        <div>
          <dt className="text-text-muted">Reserved / committed</dt>
          <dd className="font-medium tabular-nums text-text-primary">
            {expenditure.reservedCredits} cr
          </dd>
        </div>
        <div>
          <dt className="text-text-muted">Confirmed consumed</dt>
          <dd className="font-medium tabular-nums text-text-primary">
            {expenditure.confirmedCredits} cr
          </dd>
        </div>
        <div>
          <dt className="text-text-muted">Remaining authorized</dt>
          <dd className="font-medium tabular-nums text-text-primary">
            {expenditure.remainingVideoCredits} cr
            {expenditure.remainingCampaignCredits != null ? (
              <span className="block text-[11px] font-normal text-text-muted">
                Campaign: {expenditure.remainingCampaignCredits}/
                {expenditure.campaignLimit} cr
              </span>
            ) : null}
          </dd>
        </div>
      </dl>
      {expenditure.reconciliationPending ? (
        <p className="mt-2 rounded bg-amber-500/10 px-2 py-1 text-[11px] text-amber-800 dark:text-amber-300">
          Pending reconciliation: {expenditure.uncertainCredits} cr has an
          unconfirmed provider outcome and is held from duplicate retries.
        </p>
      ) : null}
    </div>
  );
}

function snapshotFromPost(
  post: PostWithProductionState,
  uxStatus: ContentUxStatus,
  demoMode: boolean,
  job: VideoRenderJobSnapshot | null,
  engine: string | null,
  metrics: Record<string, unknown> | null,
  nowMs: number
): ProductionProgressSnapshot {
  return buildProductionProgressSnapshot({
    contentType: post.content_type,
    pipelineStage: post.pipeline_stage,
    uxStatus,
    caption: post.caption,
    imageUrl: post.image_url,
    videoUrl: post.video_url,
    brandedVideoUrl: post.branded_video_url,
    videoStoryboard: (post as { video_storyboard?: unknown }).video_storyboard,
    gate1Status: post.gate1_status,
    gate1ReviewedAt: post.gate1_reviewed_at,
    updatedAt: post.updated_at,
    errorMessage: post.error_message,
    demoMode,
    job,
    engine,
    metrics,
    nowMs,
  });
}

export function ProductionProgress({
  post,
  uxStatus,
  demoMode = false,
  onProgressUpdate,
}: ProductionProgressProps) {
  const isVideoPost = post.content_type.trim().toLowerCase() === "video";

  // Persist last known valid server state across transient network/API errors.
  const [serverState, setServerState] = useState<{
    snapshot: ProductionProgressSnapshot;
    ux: ContentUxStatusView | null;
    job: VideoRenderJobSnapshot | null;
    engine: string | null;
    metrics: Record<string, unknown> | null;
    previousAttempts: PreviousAttemptItem[];
  } | null>(null);
  const [connectionError, setConnectionError] = useState<string | null>(null);
  const [reconnecting, setReconnecting] = useState(false);
  const [resuming, setResuming] = useState(false);
  const [resumeError, setResumeError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const [detailsOpen, setDetailsOpen] = useState(false);

  const prevHealthRef = useRef<ProductionProgressSnapshot["health"] | null>(
    null
  );
  const onProgressUpdateRef = useRef(onProgressUpdate);
  onProgressUpdateRef.current = onProgressUpdate;

  // Reset cached state only when switching to a different post.
  useEffect(() => {
    setServerState(null);
    setConnectionError(null);
    setResumeError(null);
    prevHealthRef.current = null;
  }, [post.id]);

  const shouldPoll =
    uxStatus === "waiting" ||
    uxStatus === "generating" ||
    uxStatus === "changes_requested" ||
    uxStatus === "needs_attention" ||
    post.pipeline_stage === "producing" ||
    post.pipeline_stage === "copywriting" ||
    post.pipeline_stage === "visual";

  const shouldShow =
    shouldPoll ||
    (isVideoPost &&
      (uxStatus === "ready_for_review" ||
        uxStatus === "approved" ||
        uxStatus === "scheduled" ||
        uxStatus === "published" ||
        Boolean(post.latest_video_job)));

  useEffect(() => {
    if (!shouldPoll) return;
    const id = window.setInterval(() => setTick((n) => n + 1), 1000);
    return () => window.clearInterval(id);
  }, [shouldPoll, post.id]);

  const fetchProgress = useCallback(async () => {
    try {
      const res = await fetch(`/api/posts/${post.id}/production-progress`, {
        method: "GET",
        cache: "no-store",
      });
      if (!res.ok) {
        let message = `Unable to refresh production status (HTTP ${res.status}).`;
        try {
          const errBody = (await res.json()) as { error?: string };
          if (errBody?.error) message = errBody.error;
        } catch {
          // keep default message
        }
        setConnectionError(message);
        return;
      }

      const body = (await res.json()) as {
        data?: {
          snapshot?: ProductionProgressSnapshot;
          ux?: ContentUxStatusView | null;
          job?: VideoRenderJobSnapshot | null;
          engine?: string | null;
          metrics?: Record<string, unknown> | null;
          previousAttempts?: PreviousAttemptItem[];
        };
      };

      const nextSnapshot = body.data?.snapshot;
      if (!nextSnapshot) {
        setConnectionError("Production status response was incomplete.");
        return;
      }

      const nextPayload = {
        snapshot: nextSnapshot,
        ux: body.data?.ux ?? null,
        job: body.data?.job ?? null,
        engine: body.data?.engine ?? null,
        metrics: body.data?.metrics ?? null,
        previousAttempts: body.data?.previousAttempts ?? [],
      };

      setConnectionError(null);
      setServerState(nextPayload);
      onProgressUpdateRef.current?.({
        snapshot: nextPayload.snapshot,
        ux: nextPayload.ux,
        job: nextPayload.job,
        engine: nextPayload.engine,
        metrics: nextPayload.metrics,
        connectionInterrupted: false,
      });

      const prevHealth = prevHealthRef.current;
      prevHealthRef.current = nextSnapshot.health;
      if (
        prevHealth &&
        prevHealth !== "complete" &&
        (nextSnapshot.health === "complete" || nextSnapshot.health === "failed")
      ) {
        window.dispatchEvent(new CustomEvent("tropiad:workspace-refresh"));
      }
    } catch {
      setConnectionError(
        "Temporary connection interruption while checking production progress. Showing last known progress."
      );
    }
  }, [post.id]);

  useEffect(() => {
    if (!shouldShow || !isVideoPost) return;
    let active = true;
    const run = async () => {
      if (!active) return;
      await fetchProgress();
    };
    void run();
    if (!shouldPoll) {
      return () => {
        active = false;
      };
    }
    const id = window.setInterval(() => {
      void run();
    }, 5000);
    return () => {
      active = false;
      window.clearInterval(id);
    };
  }, [shouldShow, shouldPoll, isVideoPost, fetchProgress]);

  if (!shouldShow) {
    return null;
  }

  void tick;
  const effectiveJob = serverState?.job ?? post.latest_video_job ?? null;
  const effectiveEngine =
    serverState?.engine ?? effectiveJob?.engine ?? null;
  const effectiveMetrics = serverState?.metrics ?? null;

  // Prefer the last valid server snapshot (recomputing live elapsedMs while active),
  // never silently reverting to an earlier stage on transient API failures.
  const snapshot = serverState
    ? {
        ...serverState.snapshot,
        elapsedMs:
          serverState.snapshot.startedAt &&
          (serverState.snapshot.health === "active" ||
            serverState.snapshot.health === "queued" ||
            serverState.snapshot.health === "stalled")
            ? Math.max(
                0,
                Date.now() - Date.parse(serverState.snapshot.startedAt)
              )
            : serverState.snapshot.elapsedMs,
      }
    : snapshotFromPost(
        post,
        uxStatus,
        demoMode,
        effectiveJob,
        effectiveEngine,
        effectiveMetrics,
        Date.now()
      );

  const connectionInterrupted = Boolean(connectionError);

  const lastActivityLabel = (() => {
    if (!snapshot.lastActivityAt) return "No backend activity recorded";
    try {
      return formatDistanceStrict(
        new Date(snapshot.lastActivityAt),
        new Date(),
        { addSuffix: true }
      );
    } catch {
      return snapshot.lastActivityAt;
    }
  })();

  const handleReconnect = async () => {
    setReconnecting(true);
    try {
      await fetchProgress();
    } finally {
      setReconnecting(false);
    }
  };

  const handleResume = async () => {
    setResuming(true);
    setResumeError(null);
    try {
      const res = await fetch(`/api/posts/${post.id}/resume-production`, {
        method: "POST",
      });
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        setResumeError(
          body.error ?? `Resume request rejected (HTTP ${res.status}).`
        );
      } else {
        window.dispatchEvent(new CustomEvent("tropiad:workspace-refresh"));
        await fetchProgress();
      }
    } catch {
      setResumeError("Network error requesting resume. Please try again.");
    } finally {
      setResuming(false);
    }
  };

  const previousAttempts = serverState?.previousAttempts ?? [];
  const currentAttemptLabel = effectiveJob?.id
    ? `Current attempt #${effectiveJob.attemptCount ?? 1} · job ${effectiveJob.id.slice(0, 8)}`
    : null;

  return (
    <section
      className="space-y-3"
      aria-label="Production progress"
      aria-live="polite"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="space-y-0.5">
          <h4 className="micro-label">Production</h4>
          <p
            className={cn(
              "text-sm font-medium",
              healthTone(snapshot.health, connectionInterrupted)
            )}
          >
            {healthLabel(snapshot.health, connectionInterrupted)}
            {snapshot.health === "active" && !connectionInterrupted ? (
              <Loader2
                className="ml-1.5 inline h-3.5 w-3.5 animate-spin align-[-2px]"
                aria-hidden
              />
            ) : null}
          </p>
          {currentAttemptLabel ? (
            <p className="text-[11px] text-text-muted">{currentAttemptLabel}</p>
          ) : null}
        </div>
        <dl className="grid grid-cols-2 gap-x-4 gap-y-0.5 text-right text-xs text-text-muted">
          <dt>Elapsed</dt>
          <dd className="font-medium tabular-nums text-text-primary">
            {formatElapsed(snapshot.elapsedMs)}
          </dd>
          <dt>Last activity</dt>
          <dd className="font-medium text-text-primary">{lastActivityLabel}</dd>
        </dl>
      </div>

      {connectionInterrupted ? (
        <div
          role="alert"
          className="flex items-start justify-between gap-3 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-900 dark:text-amber-200"
        >
          <div className="flex items-start gap-2">
            <WifiOff className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
            <div>
              <p className="font-medium">Connection interrupted</p>
              <p className="opacity-90">
                {connectionError} Last known progress is preserved below.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => void handleReconnect()}
            disabled={reconnecting}
            className="inline-flex shrink-0 items-center gap-1 rounded-md border border-amber-600/40 bg-bg-surface px-2.5 py-1 text-xs font-medium text-foreground hover:bg-bg-surface-hover disabled:opacity-50"
          >
            <RefreshCw
              className={cn("h-3 w-3", reconnecting && "animate-spin")}
              aria-hidden
            />
            Reconnect
          </button>
        </div>
      ) : null}

      <p className="text-sm text-text-primary">
        Current operation:{" "}
        <span className="font-medium">{snapshot.currentOperation}</span>
      </p>

      <ol className="space-y-1.5">
        {snapshot.stages.map((stage) => {
          const status =
            stage.status ??
            (stage.complete
              ? "completed"
              : stage.active
                ? "processing"
                : "pending");
          return (
            <li
              key={stage.id}
              className={cn(
                "flex items-center justify-between gap-2 text-sm",
                status === "processing"
                  ? "font-medium text-text-primary"
                  : status === "failed"
                    ? "font-medium text-tbc-red"
                    : status === "completed"
                      ? "text-text-muted"
                      : "text-text-muted/70"
              )}
            >
              <span className="flex items-center gap-2">
                <StageStatusIcon stage={stage} />
                <span>{stage.label}</span>
              </span>
              <span
                className={cn(
                  "text-[11px]",
                  status === "failed"
                    ? "text-tbc-red"
                    : status === "completed"
                      ? "text-emerald-700 dark:text-emerald-400"
                      : status === "processing"
                        ? "text-amber-700 dark:text-amber-300"
                        : "text-text-muted/70"
                )}
              >
                {stageStatusText(stage, snapshot.health)}
              </span>
            </li>
          );
        })}
      </ol>

      {snapshot.expenditure ? (
        <ExpenditurePanel expenditure={snapshot.expenditure} />
      ) : null}

      {snapshot.recoveryHint && snapshot.health !== "active" ? (
        <div
          role="status"
          className="flex items-start gap-2 rounded-lg border border-tbc-red/30 bg-tbc-red-light px-3 py-2.5 text-sm text-tbc-red dark:bg-tbc-red/10"
        >
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
          <div className="space-y-1">
            <p className="font-medium">
              {snapshot.health === "failed" ? "Production failed" : "Recovery"}
            </p>
            <p className="text-xs opacity-90">{snapshot.recoveryHint}</p>
            {snapshot.health === "stalled" && !connectionInterrupted ? (
              <div className="space-y-2 pt-1">
                <p className="text-xs opacity-80">
                  Resume continues from the last persisted checkpoint without
                  regenerating completed footage.
                </p>
                <button
                  type="button"
                  disabled={resuming}
                  className="rounded-md border border-tbc-red/40 bg-bg-surface px-2.5 py-1 text-xs font-medium text-tbc-red hover:bg-bg-surface-hover disabled:opacity-50"
                  onClick={() => void handleResume()}
                >
                  {resuming ? "Resuming..." : "Resume production"}
                </button>
                {resumeError ? (
                  <p className="text-xs font-medium text-tbc-red">
                    {resumeError}
                  </p>
                ) : null}
              </div>
            ) : null}
          </div>
        </div>
      ) : null}

      {previousAttempts.length > 0 ? (
        <details className="rounded-lg border border-border-subtle px-3 py-2 text-xs">
          <summary className="cursor-pointer text-text-muted">
            Historical render attempts ({previousAttempts.length})
          </summary>
          <ul className="mt-2 space-y-1.5 text-text-muted">
            {previousAttempts.map((attempt) => (
              <li
                key={attempt.id}
                className="rounded border border-border-subtle px-2 py-1"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-medium text-text-primary">
                    {attempt.engine ?? "video"} · {attempt.state ?? "unknown"}
                  </span>
                  <span>
                    {attempt.actualKieCredits != null
                      ? `${attempt.actualKieCredits} cr`
                      : "0 cr"}
                  </span>
                </div>
                {attempt.errorMessage ? (
                  <p className="mt-0.5 line-clamp-2 text-[11px] text-tbc-red">
                    {attempt.errorMessage}
                  </p>
                ) : null}
              </li>
            ))}
          </ul>
        </details>
      ) : null}

      {snapshot.technicalDetail ? (
        <details
          open={detailsOpen}
          onToggle={(e) => setDetailsOpen((e.target as HTMLDetailsElement).open)}
          className="rounded-lg border border-border-subtle px-3 py-2 text-sm"
        >
          <summary className="cursor-pointer text-text-muted">
            Technical details
          </summary>
          <p className="mt-2 whitespace-pre-wrap break-words text-xs text-text-muted">
            {snapshot.technicalDetail}
          </p>
        </details>
      ) : null}
    </section>
  );
}
