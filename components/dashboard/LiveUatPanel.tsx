"use client";

import { useCallback, useEffect, useState } from "react";

import { Button } from "@/components/ui/button";

type LiveUatPost = {
  id: string;
  concept: string | null;
  content_category: string | null;
  gate1_status: string;
  gate2_status: string;
  pipeline_stage: string;
  production_mode: string | null;
  creative_style: string | null;
  featured_product_id: string | null;
  image_url: string | null;
  caption: string | null;
  hashtags: string[] | null;
  media_provider: string | null;
  visual_prompt: string | null;
  error_message: string | null;
  edit_feedback: string | null;
};

type StatusPayload = {
  authorized: boolean;
  profile?: {
    id: string;
    label: string;
    marker: string;
    conceptCount: number;
    scenarioGuided: boolean;
    usdCeiling: number;
  };
  costEstimate?: {
    currency: string;
    estimatedClaudeUsd: {
      low: number;
      high: number;
      recommendedAuthorization: number;
    };
    assumptions: Record<string, number | string>;
    notes: string[];
  };
  budget: Record<string, { max: number; used: number }>;
  productRefs: Record<
    string,
    { id: string; sku: string; name: string; role: string }
  >;
  posts: LiveUatPost[];
  recovery?: {
    ideationRawAvailable: boolean;
    ideationRawPath: string | null;
    originalResponseRecoverable: boolean;
  };
  providers?: {
    primary: string;
    fallback: string | null;
    cloudflareEnabled: boolean;
    replicateFallbackEnabled: boolean;
    replicatePaidFallbackAuthorized: boolean;
    cloudflareFreeOnly: boolean;
  };
  flags: {
    schnellEnabled: boolean;
    protectedAiBackground: boolean;
    kontextEnabled: boolean;
    cloudflareEnabled?: boolean;
  };
  session: {
    id: string;
    status: string;
    events: Array<{ at: string; message: string }>;
    lastError?: string | null;
    trendRecoveredViaFallback?: boolean;
    trendBrief: { angles?: Array<{ angle: string; why_now: string }> } | null;
  } | null;
};

async function callLiveUat(body?: Record<string, unknown>) {
  const res = await fetch("/api/admin/live-uat", {
    method: body ? "POST" : "GET",
    headers: body ? { "Content-Type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = await res.json();
  if (!res.ok) {
    throw new Error(json?.error ?? json?.message ?? `HTTP ${res.status}`);
  }
  return json.data ?? json;
}

function isTemplateFallback(provider: string | null | undefined) {
  return (
    provider === "template-composition" ||
    provider === "template-fallback" ||
    provider === "protected-composition"
  );
}

export function LiveUatPanel() {
  const [status, setStatus] = useState<StatusPayload | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState("Tighten composition hierarchy");

  const refresh = useCallback(async () => {
    try {
      setError(null);
      const data = (await callLiveUat()) as StatusPayload;
      setStatus(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const run = async (action: string, postId?: string) => {
    setBusy(action + (postId ?? ""));
    setError(null);
    try {
      await callLiveUat({
        action,
        postId,
        feedback: action === "reject_retry" ? feedback : undefined,
      });
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      await refresh();
    } finally {
      setBusy(null);
    }
  };

  const trendUsed = (status?.budget?.trend_research?.used ?? 0) > 0;
  const canResume =
    Boolean(status?.authorized) &&
    (Boolean(status?.session?.status === "failed") ||
      (trendUsed && (status?.posts?.length ?? 0) === 0));
  const canStart =
    Boolean(status?.authorized) &&
    !trendUsed &&
    (status?.posts?.length ?? 0) === 0 &&
    !busy;

  return (
    <div className="space-y-6">
      <header className="surface-card border border-amber-500/40 bg-amber-50 p-5 dark:bg-amber-950/30">
        <p className="micro-label text-amber-800 dark:text-amber-300">
          Local-only Live UAT
        </p>
        <h1 className="mt-1 text-2xl font-semibold text-[var(--text-primary)]">
          {status?.profile?.label ?? "Phase 2.3 correction validation"}
        </h1>
        <p className="mt-2 max-w-3xl text-sm text-[var(--text-secondary)]">
          Normal tropiAd workflow: trend → {status?.profile?.conceptCount ?? 7}{" "}
          Image concepts → Gate 1 approve → caption/visual/compose → Gate 2
          review. Claude chooses categories and production modes. Cloudflare is
          primary for freeform plates; Replicate/Kontext stay off. Generation
          never starts automatically — you click each step.
        </p>
      </header>

      {error ? (
        <div
          role="alert"
          className="rounded-lg border border-red-300 bg-red-50 px-4 py-3 text-sm text-red-800 dark:border-red-500/40 dark:bg-red-950/40 dark:text-red-200"
        >
          {error}
        </div>
      ) : null}

      {status?.session?.lastError ? (
        <div className="rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900 dark:border-amber-500/40 dark:bg-amber-950/40 dark:text-amber-100">
          <div className="font-medium">Last session error</div>
          <p className="mt-1">{status.session.lastError}</p>
        </div>
      ) : null}

      <section className="grid gap-4 md:grid-cols-3">
        <div className="surface-card p-4 text-sm text-[var(--text-primary)]">
          <div className="font-medium">Authorization</div>
          <p className="mt-2 text-[var(--text-secondary)]">
            Chargeable:{" "}
            <span
              className={
                status?.authorized
                  ? "font-medium text-emerald-700 dark:text-emerald-400"
                  : "font-medium text-amber-700 dark:text-amber-300"
              }
            >
              {status?.authorized ? "enabled" : "blocked — approve spend first"}
            </span>
          </p>
          {status?.costEstimate ? (
            <p className="mt-2 text-xs text-[var(--text-secondary)]">
              Est. Claude: ${status.costEstimate.estimatedClaudeUsd.low.toFixed(2)}–
              ${status.costEstimate.estimatedClaudeUsd.high.toFixed(2)} (auth ≤ $
              {status.costEstimate.estimatedClaudeUsd.recommendedAuthorization.toFixed(
                2
              )}
              ). Cloudflare $0 (free plan).
            </p>
          ) : null}
          <p className="mt-2 text-xs text-[var(--text-muted)]">
            Profile: {status?.profile?.id ?? "validation"} · marker{" "}
            {status?.profile?.marker ?? "—"}
          </p>
          <p className="mt-1 text-xs text-[var(--text-muted)]">
            Primary: {status?.providers?.primary ?? "cloudflare"} · Replicate
            paid: blocked · CF free-only:{" "}
            {status?.providers?.cloudflareFreeOnly === false ? "off" : "on"}
          </p>
        </div>
        <div className="surface-card p-4 text-sm text-[var(--text-primary)] md:col-span-2">
          <div className="font-medium">
            Request budgets (this session only)
          </div>
          <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-4">
            {status
              ? Object.entries(status.budget).map(([key, row]) => (
                  <div
                    key={key}
                    className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface-hover)] px-2 py-1.5 text-xs"
                  >
                    <div className="text-[var(--text-muted)]">{key}</div>
                    <div>
                      {row.used}/{row.max}
                    </div>
                  </div>
                ))
              : null}
          </div>
        </div>
      </section>

      <section className="flex flex-wrap items-center gap-3">
        <Button
          type="button"
          disabled={!canStart}
          onClick={() => void run("start")}
          className="bg-amber-600 text-black hover:bg-amber-500"
        >
          {busy === "start" ? "Starting…" : "Start isolated test (trend + ideation)"}
        </Button>
        <Button
          type="button"
          variant="outline"
          disabled={!canResume || Boolean(busy)}
          onClick={() => void run("resume")}
        >
          {busy === "resume" ? "Resuming…" : "Resume failed stage"}
        </Button>
        <Button
          type="button"
          variant="outline"
          disabled={Boolean(busy)}
          onClick={() => void run("repair_briefs")}
        >
          {busy === "repair_briefs" ? "Repairing…" : "Repair briefs from artifact"}
        </Button>
        <Button
          type="button"
          variant="outline"
          disabled={Boolean(busy)}
          onClick={() => void run("probe_cloudflare")}
        >
          {busy === "probe_cloudflare" ? "Probing…" : "Probe Cloudflare (read-only)"}
        </Button>
        <Button
          type="button"
          variant="outline"
          disabled={Boolean(busy)}
          onClick={() => void refresh()}
        >
          Refresh
        </Button>
      </section>

      {status?.session?.trendBrief?.angles?.length ? (
        <section className="surface-card p-4">
          <h2 className="text-sm font-semibold text-[var(--text-primary)]">
            Trend research angles
          </h2>
          <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-[var(--text-secondary)]">
            {status.session.trendBrief.angles.map((angle) => (
              <li key={angle.angle}>
                <span className="text-[var(--text-primary)]">{angle.angle}</span>{" "}
                — {angle.why_now}
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <section className="space-y-4">
        <h2 className="text-sm font-semibold text-[var(--text-primary)]">
          Generated concepts
        </h2>
        {(status?.posts ?? []).length === 0 ? (
          <p className="text-sm text-[var(--text-muted)]">No Live UAT posts yet.</p>
        ) : (
          status?.posts.map((post) => (
            <article key={post.id} className="surface-card p-4">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0 flex-1">
                  <p className="text-xs text-[var(--text-muted)]">{post.id}</p>
                  <p className="mt-1 text-sm text-[var(--text-primary)]">
                    {post.concept}
                  </p>
                  <p className="mt-2 text-xs text-[var(--text-muted)]">
                    requested/actual mode: {post.production_mode ?? "—"} · style{" "}
                    {post.creative_style ?? "—"} · provider{" "}
                    {post.media_provider ?? "—"} · gate1={post.gate1_status} ·{" "}
                    {post.pipeline_stage}
                  </p>
                  {isTemplateFallback(post.media_provider) ? (
                    <p className="mt-1 text-xs font-medium text-amber-700 dark:text-amber-300">
                      Template / composition artwork — not a successful AI image
                      generation.
                    </p>
                  ) : null}
                  {post.media_provider === "cloudflare-flux-schnell" ? (
                    <p className="mt-1 text-xs font-medium text-emerald-700 dark:text-emerald-400">
                      Cloudflare AI image plate + Sharp brand composition.
                    </p>
                  ) : null}
                </div>
                <div className="flex flex-wrap gap-2">
                  {post.gate1_status === "pending" ? (
                    <Button
                      type="button"
                      size="sm"
                      disabled={Boolean(busy)}
                      onClick={() => void run("approve", post.id)}
                      className="bg-emerald-700 text-white hover:bg-emerald-600"
                    >
                      Approve Gate 1
                    </Button>
                  ) : null}
                  {post.gate1_status === "approved" &&
                  post.pipeline_stage !== "ready" &&
                  !post.visual_prompt ? (
                    <Button
                      type="button"
                      size="sm"
                      disabled={Boolean(busy)}
                      onClick={() => void run("advance", post.id)}
                      className="bg-sky-700 text-white hover:bg-sky-600"
                    >
                      Advance production
                    </Button>
                  ) : null}
                  {post.visual_prompt ? (
                    <Button
                      type="button"
                      size="sm"
                      disabled={Boolean(busy)}
                      onClick={() => void run("retry_image", post.id)}
                      className="bg-cyan-800 text-white hover:bg-cyan-700"
                    >
                      {busy === `retry_image${post.id}`
                        ? "Retrying image…"
                        : "Retry image only (Cloudflare)"}
                    </Button>
                  ) : null}
                  {post.pipeline_stage === "ready" ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={Boolean(busy)}
                      onClick={() => void run("reject_retry", post.id)}
                    >
                      Reject for retry
                    </Button>
                  ) : null}
                </div>
              </div>
              {post.caption ? (
                <p className="mt-3 text-sm text-[var(--text-secondary)]">
                  <span className="text-[var(--text-muted)]">Caption:</span>{" "}
                  {post.caption}
                </p>
              ) : null}
              {post.image_url ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={post.image_url}
                  alt="Live UAT creative"
                  className="mt-3 max-h-80 rounded-lg border border-[var(--border-subtle)]"
                />
              ) : null}
              {post.error_message ? (
                <p className="mt-2 text-xs text-red-700 dark:text-red-300">
                  {post.error_message}
                </p>
              ) : null}
            </article>
          ))
        )}
      </section>

      <section className="surface-card p-4">
        <label className="text-xs text-[var(--text-muted)]">Retry feedback</label>
        <input
          value={feedback}
          onChange={(e) => setFeedback(e.target.value)}
          className="mt-1 w-full rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2 text-sm text-[var(--text-primary)]"
        />
        <p className="mt-3 text-xs text-[var(--text-muted)]">
          Image-only retry reuses the existing visual prompt and brief. It does
          not call Claude. Confirm Cloudflare free-plan status before authorizing
          live generation.
        </p>
      </section>
    </div>
  );
}
