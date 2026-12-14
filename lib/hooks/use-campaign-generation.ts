"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";

import type { CampaignProgressView } from "@/lib/agents/campaign-progress";

type ApiPayload<T> = {
  data: T | null;
  error: string | null;
  code?: string;
  transient?: boolean;
};

const STORAGE_KEY = "tropiad.campaign.activeRunId";
export const BASE_POLL_MS = 2_000;
export const MAX_POLL_BACKOFF_MS = 30_000;

export function computeNextPollDelayMs(consecutiveFailures: number): number {
  if (consecutiveFailures <= 0) return BASE_POLL_MS;
  return Math.min(
    MAX_POLL_BACKOFF_MS,
    BASE_POLL_MS * 2 ** Math.min(consecutiveFailures, 5)
  );
}

class CampaignApiError extends Error {
  readonly status: number | null;
  readonly transient: boolean;
  readonly isAuthFailure: boolean;

  constructor(
    message: string,
    opts: { status?: number | null; transient?: boolean } = {}
  ) {
    super(message);
    this.name = "CampaignApiError";
    this.status = opts.status ?? null;
    this.isAuthFailure = opts.status === 401 || opts.status === 403;
    this.transient =
      opts.transient === true ||
      opts.status === 502 ||
      opts.status === 503 ||
      opts.status === 504 ||
      opts.status === null ||
      opts.status === undefined;
  }
}

function writeStoredRunId(runId: string | null) {
  try {
    if (runId) {
      window.sessionStorage.setItem(STORAGE_KEY, runId);
    } else {
      window.sessionStorage.removeItem(STORAGE_KEY);
    }
  } catch {
    // ignore
  }
}

/**
 * Accept a campaign promptly, then drive bounded /process ticks while polling
 * durable progress independently with exponential backoff on connectivity issues
 * and immediate stop on terminal/stalled states.
 */
export function useCampaignGeneration(
  companySlug: string,
  options: {
    onCampaignStarted?: (progress: CampaignProgressView) => void | Promise<void>;
    onIdeasReady?: () => void | Promise<void>;
    enabled?: boolean;
  } = {}
) {
  const [starting, setStarting] = useState(false);
  const [processing, setProcessing] = useState(false);
  const [clientResuming, setClientResuming] = useState(false);
  const [resumingStage, setResumingStage] = useState<
    "research" | "ideation" | null
  >(null);
  const [progress, setProgress] = useState<CampaignProgressView | null>(null);
  const [connectionDegraded, setConnectionDegraded] = useState(false);
  const [connectionMessage, setConnectionMessage] = useState<string | null>(
    null
  );
  const [authFailure, setAuthFailure] = useState(false);
  const inFlightStart = useRef(false);
  const inFlightProcess = useRef(false);
  const consecutiveFailuresRef = useRef(0);
  const onCampaignStartedRef = useRef(options.onCampaignStarted);
  const onIdeasReadyRef = useRef(options.onIdeasReady);
  const completedToastFor = useRef<string | null>(null);
  const progressRef = useRef<CampaignProgressView | null>(null);

  useEffect(() => {
    onCampaignStartedRef.current = options.onCampaignStarted;
  }, [options.onCampaignStarted]);

  useEffect(() => {
    onIdeasReadyRef.current = options.onIdeasReady;
  }, [options.onIdeasReady]);

  useEffect(() => {
    progressRef.current = progress;
  }, [progress]);

  const applyProgress = useCallback(
    async (
      next: CampaignProgressView | null,
      applyOptions: { announceTerminal?: boolean; clearResuming?: boolean } = {}
    ) => {
      if (applyOptions.clearResuming) {
        setClientResuming(false);
        setResumingStage(null);
      }
      setProgress(next);
      progressRef.current = next;
      if (!next) {
        writeStoredRunId(null);
        return;
      }
      writeStoredRunId(next.runId);

      // Backend confirmed a running generation attempt after a client resume.
      if (
        next.status === "pending" &&
        !next.orphanedStage &&
        next.attemptHistory.some(
          (h) =>
            (h.stage === "ideation" || h.stage === "trend_research") &&
            h.status === "running"
        )
      ) {
        setClientResuming(false);
        setResumingStage(null);
      }
      if (next.terminal && next.health !== "failed" && next.health !== "stalled") {
        setClientResuming(false);
        setResumingStage(null);
      }

      if (applyOptions.announceTerminal === false) {
        if (
          next.status === "failed" ||
          next.health === "stalled" ||
          next.status === "gate1_pending" ||
          next.status === "gate2_pending" ||
          next.status === "publishing" ||
          next.status === "complete"
        ) {
          completedToastFor.current =
            next.status === "failed" || next.health === "stalled"
              ? `fail:${next.runId}`
              : next.runId;
        }
        return;
      }

      const ideasReady =
        next.status === "gate1_pending" ||
        next.status === "gate2_pending" ||
        next.status === "publishing" ||
        next.status === "complete";

      if (ideasReady && completedToastFor.current !== next.runId) {
        completedToastFor.current = next.runId;
        toast.success(
          next.ideaCount > 0
            ? `${next.ideaCount} idea${next.ideaCount === 1 ? "" : "s"} ready in Content Workspace.`
            : "Campaign generation finished."
        );
        if (onIdeasReadyRef.current) {
          await onIdeasReadyRef.current();
        }
      }

      if (
        (next.status === "failed" || next.health === "stalled") &&
        completedToastFor.current !== `fail:${next.runId}`
      ) {
        completedToastFor.current = `fail:${next.runId}`;
        toast.error(
          next.userMessage ||
            (next.health === "stalled"
              ? "Campaign generation stalled."
              : "Campaign generation failed.")
        );
        if (onIdeasReadyRef.current) {
          await onIdeasReadyRef.current();
        }
      }
    },
    []
  );

  const fetchProgress = useCallback(
    async (runId?: string | null) => {
      if (!companySlug) return null;
      const query = runId ? `?runId=${encodeURIComponent(runId)}` : "";
      let response: Response;
      try {
        response = await fetch(
          `/api/admin/clients/${companySlug}/campaign${query}`,
          { method: "GET", cache: "no-store" }
        );
      } catch {
        throw new CampaignApiError(
          "Temporary connection issue reaching the server.",
          { status: null, transient: true }
        );
      }

      let payload: ApiPayload<{ progress: CampaignProgressView | null }> = {
        data: null,
        error: null,
      };
      try {
        payload = (await response.json()) as ApiPayload<{
          progress: CampaignProgressView | null;
        }>;
      } catch {
        // Non-JSON gateway response
      }

      if (!response.ok || payload.error) {
        throw new CampaignApiError(
          payload.error ?? "Failed to load campaign progress.",
          {
            status: response.status,
            transient: payload.transient === true || response.status >= 502,
          }
        );
      }
      return payload.data?.progress ?? null;
    },
    [companySlug]
  );

  const processOnce = useCallback(
    async (
      runId: string,
      processOptions: {
        authorizeIdeationRetry?: boolean;
        authorizeResearchRetry?: boolean;
      } = {}
    ) => {
      if (inFlightProcess.current) return null;
      inFlightProcess.current = true;
      setProcessing(true);
      try {
        let response: Response;
        try {
          response = await fetch(
            `/api/admin/clients/${companySlug}/campaign/process`,
            {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                runId,
                authorizeIdeationRetry:
                  processOptions.authorizeIdeationRetry === true,
                authorizeResearchRetry:
                  processOptions.authorizeResearchRetry === true,
              }),
            }
          );
        } catch {
          throw new CampaignApiError(
            "Temporary connection issue communicating with campaign processor.",
            { status: null, transient: true }
          );
        }

        let payload: ApiPayload<{
          progress: CampaignProgressView | null;
          message?: string;
          advanced?: boolean;
          requiresAuthorization?: boolean;
        }> = { data: null, error: null };
        try {
          payload = (await response.json()) as ApiPayload<{
            progress: CampaignProgressView | null;
            message?: string;
            advanced?: boolean;
            requiresAuthorization?: boolean;
          }>;
        } catch {
          // Non-JSON gateway response
        }

        if (!response.ok || payload.error) {
          throw new CampaignApiError(
            payload.error ?? "Campaign process failed.",
            {
              status: response.status,
              transient: payload.transient === true || response.status >= 502,
            }
          );
        }
        const next = payload.data?.progress ?? null;
        await applyProgress(next, { clearResuming: Boolean(next?.terminal) });
        return next;
      } finally {
        inFlightProcess.current = false;
        setProcessing(false);
      }
    },
    [applyProgress, companySlug]
  );

  const authorizeIdeationRetry = useCallback(async () => {
    const current = progressRef.current;
    if (!current?.runId) return;
    if (inFlightProcess.current || clientResuming) return;

    setClientResuming(true);
    setResumingStage("ideation");
    setAuthFailure(false);
    completedToastFor.current = null;
    toast.message(
      "Retry requested. Resuming ideation without repeating research…"
    );

    try {
      // Fire process without blocking status polls — polls continue via read-only GET.
      void processOnce(current.runId, { authorizeIdeationRetry: true }).catch(
        (error) => {
          setClientResuming(false);
          setResumingStage(null);
          toast.error(
            error instanceof Error ? error.message : "Ideation retry failed."
          );
        }
      );
    } catch (error) {
      setClientResuming(false);
      setResumingStage(null);
      toast.error(
        error instanceof Error ? error.message : "Ideation retry failed."
      );
    }
  }, [clientResuming, processOnce]);

  const authorizeResearchRetry = useCallback(async () => {
    const current = progressRef.current;
    if (!current?.runId) return;
    if (inFlightProcess.current || clientResuming) return;

    setClientResuming(true);
    setResumingStage("research");
    setAuthFailure(false);
    completedToastFor.current = null;
    toast.message("Retry requested. Resuming trend research on this campaign…");

    try {
      void processOnce(current.runId, { authorizeResearchRetry: true }).catch(
        (error) => {
          setClientResuming(false);
          setResumingStage(null);
          toast.error(
            error instanceof Error ? error.message : "Research retry failed."
          );
        }
      );
    } catch (error) {
      setClientResuming(false);
      setResumingStage(null);
      toast.error(
        error instanceof Error ? error.message : "Research retry failed."
      );
    }
  }, [clientResuming, processOnce]);

  const inspectCampaign = useCallback(
    async (runId: string | null) => {
      if (!runId) {
        await applyProgress(null, { announceTerminal: false });
        return;
      }
      const next = await fetchProgress(runId);
      if (next) {
        await applyProgress(next, { announceTerminal: false });
      }
    },
    [applyProgress, fetchProgress]
  );

  const startCampaign = useCallback(async (options?: { confirmed?: boolean }) => {
    if (!companySlug) {
      toast.error("Client slug is missing.");
      return;
    }
    if (inFlightStart.current) return;

    if (!options?.confirmed) {
      const confirmed = window.confirm(
        "Start paid campaign generation for the current campaign week? This begins trend research and concept generation."
      );
      if (!confirmed) return;
    }

    inFlightStart.current = true;
    setStarting(true);
    setAuthFailure(false);
    try {
      const response = await fetch(
        `/api/admin/clients/${companySlug}/run-now`,
        { method: "POST" }
      );
      const payload = (await response.json()) as ApiPayload<{
        runId: string;
        progress: CampaignProgressView;
        alreadyTerminal?: boolean;
        canProcess?: boolean;
        message?: string;
      }>;

      if (!response.ok || payload.error || !payload.data) {
        throw new Error(payload.error ?? "Failed to start campaign.");
      }

      const next = payload.data.progress;
      await applyProgress(next);
      if (onCampaignStartedRef.current) {
        await onCampaignStartedRef.current(next);
      }

      if (payload.data.alreadyTerminal) {
        toast.message(payload.data.message ?? next.userMessage);
        return;
      }

      toast.message("Campaign started. Progress updates below.");

      if (payload.data.canProcess && !next.lockedAt) {
        // Do not await — status polling continues independently via read-only GET.
        void processOnce(next.runId).catch(() => {
          // Transient poll/network errors are surfaced on the next GET poll.
        });
      }
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : "Failed to start campaign."
      );
    } finally {
      inFlightStart.current = false;
      setStarting(false);
    }
  }, [applyProgress, companySlug, processOnce]);

  const dismissProgress = useCallback(() => {
    setProgress(null);
    progressRef.current = null;
    setClientResuming(false);
    setConnectionDegraded(false);
    setConnectionMessage(null);
    writeStoredRunId(null);
  }, []);

  // Recover after refresh / navigation.
  useEffect(() => {
    if (options.enabled === false || !companySlug) return;
    let cancelled = false;
    (async () => {
      try {
        // Default progress to the current campaign week. A stored older run
        // must not hide or block the current week's start eligibility.
        const next = await fetchProgress(null);
        if (!cancelled && next) {
          await applyProgress(next, { announceTerminal: false });
          if (onCampaignStartedRef.current) {
            await onCampaignStartedRef.current(next);
          }
        }
      } catch {
        // Non-fatal on mount.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [applyProgress, companySlug, fetchProgress, options.enabled]);

  // Adaptive status polling: backs off during connectivity issues and stops
  // immediately when processing reaches a terminal or stalled state.
  const activeRunId = progress?.runId ?? null;
  const shouldPoll =
    options.enabled !== false &&
    !authFailure &&
    Boolean(activeRunId) &&
    Boolean(
      progress &&
        (!progress.terminal ||
          progress.phase === "creative_production" ||
          clientResuming)
    );

  useEffect(() => {
    if (!shouldPoll || !activeRunId) return;

    let cancelled = false;
    let pollTimer: number | null = null;

    const scheduleNext = (delayMs: number) => {
      if (cancelled) return;
      pollTimer = window.setTimeout(() => {
        void runPollCycle();
      }, delayMs);
    };

    const runPollCycle = async () => {
      if (cancelled) return;
      if (document.visibilityState === "hidden") {
        scheduleNext(computeNextPollDelayMs(consecutiveFailuresRef.current));
        return;
      }

      try {
        const latest = await fetchProgress(activeRunId);
        if (cancelled) return;

        // Clear degraded connectivity state on recovery.
        if (consecutiveFailuresRef.current > 0) {
          consecutiveFailuresRef.current = 0;
          setConnectionDegraded(false);
          setConnectionMessage(null);
        }

        if (latest) {
          await applyProgress(latest);
        }

        const current = latest ?? progressRef.current;
        const stillNeedsPolling = Boolean(
          current &&
            (!current.terminal ||
              current.phase === "creative_production" ||
              clientResuming)
        );

        if (!stillNeedsPolling) {
          return;
        }

        // Only dispatch POST /process when no backend worker holds an active lock
        // and the next bounded stage is genuinely ready to start. While a stage
        // is actively running, rely strictly on read-only GET polling above.
        if (
          current &&
          !current.terminal &&
          current.needsProcessing &&
          !current.lockedAt &&
          !inFlightProcess.current &&
          !clientResuming
        ) {
          void processOnce(current.runId).catch((err) => {
            if (err instanceof CampaignApiError && err.isAuthFailure) {
              setAuthFailure(true);
              toast.error("Your session expired. Please sign in again.");
            }
          });
        }

        scheduleNext(BASE_POLL_MS);
      } catch (error) {
        if (cancelled) return;

        if (error instanceof CampaignApiError && error.isAuthFailure) {
          setAuthFailure(true);
          setClientResuming(false);
          setConnectionDegraded(false);
          setConnectionMessage(null);
          toast.error("Your session expired. Please sign in again.");
          return;
        }

        consecutiveFailuresRef.current += 1;
        const nextDelay = computeNextPollDelayMs(
          consecutiveFailuresRef.current
        );
        setConnectionDegraded(true);
        setConnectionMessage(
          `Temporary connection issue — slowing status checks (retrying in ${Math.round(nextDelay / 1000)}s).`
        );
        scheduleNext(nextDelay);
      }
    };

    void runPollCycle();

    return () => {
      cancelled = true;
      if (pollTimer !== null) {
        window.clearTimeout(pollTimer);
      }
    };
  }, [
    activeRunId,
    applyProgress,
    clientResuming,
    fetchProgress,
    processOnce,
    shouldPoll,
  ]);

  const displayProgress =
    progress && clientResuming
      ? {
          ...progress,
          userMessage:
            resumingStage === "research"
              ? "Retry accepted. Waiting for the server to confirm trend research…"
              : "Retry accepted. Waiting for the server to confirm ideation…",
          message:
            resumingStage === "research"
              ? "Retry accepted. Waiting for the server to confirm trend research…"
              : "Retry accepted. Waiting for the server to confirm ideation…",
          health: "awaiting_provider" as const,
          stages: progress.stages.map((stage) => {
            if (resumingStage === "research") {
              if (stage.key === "research") {
                return {
                  ...stage,
                  status: "active" as const,
                  description: "Resuming trend research",
                  errorMessage: null,
                };
              }
              return {
                ...stage,
                status: "pending" as const,
                errorMessage: null,
              };
            }
            if (stage.key === "research") {
              return { ...stage, status: "completed" as const };
            }
            if (stage.key === "ideation") {
              return {
                ...stage,
                status: "active" as const,
                description: "Resuming concept ideation",
                errorMessage: null,
              };
            }
            return {
              ...stage,
              status: "pending" as const,
              errorMessage: null,
            };
          }),
        }
      : progress;

  return {
    starting,
    progress: displayProgress,
    startCampaign,
    inspectCampaign,
    dismissProgress,
    authorizeIdeationRetry,
    authorizeResearchRetry,
    retryBusy: processing || clientResuming,
    clientResuming,
    connectionDegraded,
    connectionMessage,
    authFailure,
  };
}
