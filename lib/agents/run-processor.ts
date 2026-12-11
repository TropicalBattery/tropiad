// Server-only: do not import this module into client components.
//
// DATABASE MIGRATION (comment only, do not run):
// -- create table content_runs (
// --   id uuid primary key default gen_random_uuid(),
// --   company_id uuid references companies(id) on delete cascade,
// --   week_start date not null,
// --   status text not null default 'pending',
// --   trend_brief jsonb,
// --   locked_at timestamptz,
// --   locked_by text,
// --   completed_at timestamptz,
// --   created_at timestamptz default now(),
// --   updated_at timestamptz default now()
// -- );
// -- create unique index uniq_content_runs_company_week
// --   on content_runs(company_id, week_start);
// -- create table run_steps (...);
// -- alter table posts add column if not exists run_id uuid references content_runs(id);
// -- create table cost_events (...);

import { getJamaicaWeekStartIso } from "@/lib/utils/dashboard";

import { generateCaption, generateConcepts, type Platform } from "@/lib/agents/copywriter";
import {
  completeStep,
  failStep,
  getStepStatus,
  reconcileOrphanedRunStep,
  startStep,
} from "@/lib/agents/run-steps";
import {
  isTransientNetworkError,
  isUncertainProviderOutcomeError,
  withSupabaseTransientRetry,
} from "@/lib/supabase/resilience";
import { publishPost } from "@/lib/agents/scheduler";
import {
  parseZernioAccountIds,
  resolveAccountIdForPlatform,
} from "@/lib/zernio/account-ids";
import type { TrendBrief } from "@/lib/agents/types";
import {
  renderTrendBriefBullets,
  runTrendScout,
} from "@/lib/agents/trend-scout";
import {
  resolveProductNamesForSkus,
} from "@/lib/queries/overstock";
import {
  claimOverstockSelectionsForRun,
  consumeClaimedOverstockSelections,
  recoverAbandonedOverstockClaims,
  releaseClaimedOverstockSelections,
} from "@/lib/overstock/queue";
import { loadOverstockPolicyConfig } from "@/lib/overstock/config";
import {
  evaluateInventoryAndOfferValidation,
  loadLiveInventoryValidationSnapshot,
  validatePostAtCheckpoint,
} from "@/lib/overstock/validation";
import { buildSuggestedScheduledAt } from "@/lib/agents/scheduling-heuristics";
import { markPostFailed, produceVisual } from "@/lib/agents/visual";
import { buildGate1Email, getNotificationRecipients } from "@/lib/email/templates";
import { getResendFromAddress, getNotificationSettings } from "@/lib/email/config";
import { parsePreferredTimes } from "@/lib/onboarding/completeness";
import { normalizeIndustries } from "@/lib/validations/brand-config-normalize";
import { createAdminClient } from "@/lib/supabase/admin";
import type { BrandConfig, ContentRun, Json, Post } from "@/lib/supabase/types";
import { Resend } from "resend";

function getWeekStartDate(): string {
  return getJamaicaWeekStartIso();
}

function parseTrendBrief(value: Json | null): TrendBrief | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }

  const brief = value as Record<string, unknown>;
  if (
    typeof brief.generated_at !== "string" ||
    typeof brief.industry !== "string" ||
    typeof brief.raw_text !== "string" ||
    typeof brief.fallback_used !== "boolean" ||
    !Array.isArray(brief.angles)
  ) {
    return null;
  }

  return brief as TrendBrief;
}

function toPlatform(platform: string): Platform {
  const key = platform.trim().toLowerCase();
  if (key === "instagram") return "instagram";
  if (key === "linkedin") return "linkedin";
  if (key === "x" || key === "twitter") return "x";
  if (key === "facebook") return "facebook";
  return "instagram";
}

function normalizeContentType(
  value: string
): "image" | "video" | "carousel" {
  const normalized = value.trim().toLowerCase();
  if (normalized === "video") return "video";
  if (normalized === "carousel") return "carousel";
  return "image";
}

async function fetchRunStatus(runId: string): Promise<string> {
  const admin = createAdminClient();
  const { data, error } = await admin
    .from("content_runs")
    .select("status")
    .eq("id", runId)
    .single();

  if (error || !data) {
    throw new Error(error?.message ?? `Run ${runId} not found.`);
  }

  return data.status;
}

async function clearRunLock(runId: string, lockerId: string): Promise<void> {
  const admin = createAdminClient();
  try {
    const { error } = await withSupabaseTransientRetry(
      async () =>
        await admin
          .from("content_runs")
          .update({
            locked_at: null,
            locked_by: null,
            updated_at: new Date().toISOString(),
          })
          .eq("id", runId)
          .eq("locked_by", lockerId),
      { label: `clearRunLock(${runId})` }
    );
    if (error) {
      console.error(`[run-processor] Failed to clear run lock for ${runId}:`, error.message);
    }
  } catch (err) {
    console.error(`[run-processor] Error clearing run lock for ${runId}:`, err);
  }
}

async function renewRunLock(runId: string, lockerId: string): Promise<void> {
  const admin = createAdminClient();
  try {
    await withSupabaseTransientRetry(
      async () =>
        await admin
          .from("content_runs")
          .update({
            locked_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
          })
          .eq("id", runId)
          .eq("locked_by", lockerId),
      { label: `renewRunLock(${runId})` }
    );
  } catch {
    // Non-fatal; next heartbeat or video lease protects ownership.
  }
}

async function markRunFailedSafely(runId: string): Promise<boolean> {
  const admin = createAdminClient();
  try {
    const { error } = await withSupabaseTransientRetry(
      async () =>
        await admin
          .from("content_runs")
          .update({
            status: "failed",
            updated_at: new Date().toISOString(),
          })
          .eq("id", runId),
      { label: `markRunFailed(${runId})` }
    );
    if (error) {
      console.error(`[run-processor] Failed to persist run failure for ${runId}:`, error.message);
      return false;
    }
    return true;
  } catch (err) {
    console.error(`[run-processor] Exception persisting run failure for ${runId}:`, err);
    return false;
  }
}

async function acquireRunLock(
  runId: string,
  lockerId: string
): Promise<ContentRun | null> {
  const admin = createAdminClient();
  const tenMinutesAgo = new Date(Date.now() - 10 * 60 * 1000).toISOString();

  const { data, error } = await withSupabaseTransientRetry(
    async () =>
      await admin
        .from("content_runs")
        .update({
          locked_at: new Date().toISOString(),
          locked_by: lockerId,
          updated_at: new Date().toISOString(),
        })
        .eq("id", runId)
        .neq("status", "complete")
        .neq("status", "failed")
        .or(`locked_at.is.null,locked_at.lt.${tenMinutesAgo}`)
        .select("*")
        .maybeSingle(),
    { label: `acquireRunLock(${runId})` }
  );

  if (error) {
    throw new Error(`Failed to acquire run lock: ${error.message}`);
  }

  return data;
}

async function handlePendingRun(
  run: ContentRun,
  brandConfig: BrandConfig
): Promise<{ advanced: boolean; status: string }> {
  const admin = createAdminClient();
  let brief: TrendBrief | null = parseTrendBrief(run.trend_brief);
  const trendStep = await getStepStatus(run.id, "trend_research");

  if (trendStep?.status !== "succeeded") {
    // Never automatically start a duplicate trend research Claude call if a
    // prior running step was abandoned with an uncertain provider outcome.
    if (trendStep?.status === "running") {
      await reconcileOrphanedRunStep({
        runId: run.id,
        step: trendStep,
        reason: "stale_lock",
      });
      return { advanced: false, status: "failed" };
    }

    const trendStepId = await startStep(run.id, "trend_research", {
      companyId: run.company_id,
    });

    try {
      const { isPhase3ControlledUatEnabled, mergeControlledUatTrendBrief } =
        await import("@/lib/phase3-uat/controlled");
      if (isPhase3ControlledUatEnabled()) {
        const {
          consumePhase3ControlledBudget,
          assertPhase3ClaudeCeiling,
        } = await import("@/lib/phase3-uat/spend");
        consumePhase3ControlledBudget(
          "trend_research",
          "Phase 3 controlled UAT trend research"
        );
        assertPhase3ClaudeCeiling(0.05, "Phase 3 controlled UAT trend research");
      }

      brief = await runTrendScout(brandConfig, {
        companyId: run.company_id,
        runId: run.id,
      });

      const briefToStore = isPhase3ControlledUatEnabled()
        ? mergeControlledUatTrendBrief(
            brief as unknown as Record<string, unknown>
          )
        : brief;

      const { error: briefError } = await withSupabaseTransientRetry(
        async () =>
          await admin
            .from("content_runs")
            .update({
              trend_brief: briefToStore as unknown as Json,
              updated_at: new Date().toISOString(),
            })
            .eq("id", run.id),
        { label: `saveTrendBrief(${run.id})` }
      );

      if (briefError) {
        throw new Error(`Failed to save trend brief: ${briefError.message}`);
      }

      await completeStep(trendStepId, {
        fallback_used: brief.fallback_used,
      });

      // Bound this request to one Claude-heavy stage so hosting timeouts and
      // browser aborts cannot strand an untracked ideation promise.
      return { advanced: true, status: "pending" };
    } catch (error) {
      try {
        await failStep(trendStepId, error, {
          provider_outcome_uncertain: isUncertainProviderOutcomeError(error),
          transient_network_error: isTransientNetworkError(error),
        });
      } catch (stepErr) {
        console.error(
          `[handlePendingRun] Failed to persist trend_research step error for ${run.id}:`,
          stepErr
        );
      }
      await markRunFailedSafely(run.id);
      return { advanced: false, status: "failed" };
    }
  }

  if (!brief) {
    brief = parseTrendBrief(run.trend_brief);
  }

  if (!brief) {
    throw new Error("Trend brief missing after trend research step.");
  }

  // Idempotency guard FIRST: if concepts were already persisted for this run
  // before an interrupted retry/restart, complete ideation without calling Claude.
  const { count: existingRunPostsCount, error: existingPostsError } =
    await withSupabaseTransientRetry(
      async () =>
        await admin
          .from("posts")
          .select("id", { count: "exact", head: true })
          .eq("company_id", run.company_id)
          .eq("run_id", run.id),
      { label: `countExistingPosts(${run.id})` }
    );

  if (existingPostsError) {
    throw new Error(
      `Failed to verify existing campaign concepts: ${existingPostsError.message}`
    );
  }

  const existingIdeationStep = await getStepStatus(run.id, "ideation");

  if ((existingRunPostsCount ?? 0) > 0) {
    const stepIdToComplete =
      existingIdeationStep?.id ??
      (await startStep(run.id, "ideation", {
        trendBrief: renderTrendBriefBullets(brief),
      }));
    await completeStep(stepIdToComplete, {
      conceptsGenerated: existingRunPostsCount ?? 0,
      idempotentRetryReusedExistingPosts: true,
    });
    const { error: reuseStatusError } = await withSupabaseTransientRetry(
      async () =>
        await admin
          .from("content_runs")
          .update({
            status: "gate1_pending",
            updated_at: new Date().toISOString(),
          })
          .eq("id", run.id),
      { label: `markGate1PendingReuse(${run.id})` }
    );
    if (reuseStatusError) {
      throw new Error(
        `Failed to update run status after reusing concepts: ${reuseStatusError.message}`
      );
    }
    await startStep(run.id, "gate1_review");
    return { advanced: true, status: "gate1_pending" };
  }

  // Never automatically launch a duplicate Claude ideation call when an
  // existing ideation step is still marked `running` (uncertain prior outcome).
  if (existingIdeationStep?.status === "running") {
    await reconcileOrphanedRunStep({
      runId: run.id,
      step: existingIdeationStep,
      reason: "stale_lock",
    });
    return { advanced: false, status: "failed" };
  }

  const ideationStepId = await startStep(run.id, "ideation", {
    trendBrief: renderTrendBriefBullets(brief),
  });

  let claimedSelectionIds: string[] = [];
  let claimToken: string | null = null;

  try {

    const { isPhase3ControlledUatEnabled: isControlledUat } = await import(
      "@/lib/phase3-uat/controlled"
    );
    const { isOverstockControlledUatEnabled } = await import(
      "@/lib/phase3-uat/product-allowlist"
    );
    const ideationMeta = await getStepStatus(run.id, "ideation");
    const ideationBudgetKey =
      isControlledUat() && (ideationMeta?.attempt_count ?? 1) > 1
        ? ("claude_retry" as const)
        : ("ideation" as const);

    const includeOverstockUat =
      isOverstockControlledUatEnabled() || run.week_start >= "2099-01-01";
    // Phase 3 baseline controlled UAT stays at 7 concepts; Overstock UAT uses
    // isolated `uat_queue` selections ONLY (never touching production queues).
    const shouldConsumeOverstock =
      !isControlledUat() || isOverstockControlledUatEnabled();

    let overstockContext: import("@/lib/agents/copywriter").OverstockIdeationContext | null =
      null;

    if (shouldConsumeOverstock) {
      const policy = await loadOverstockPolicyConfig();
      await recoverAbandonedOverstockClaims(
        run.company_id,
        policy.staleClaimMinutes,
        includeOverstockUat
      );

      // Live pre-claim inventory revalidation cache for queued SKUs
      const snapshotCache = new Map<
        string,
        Awaited<ReturnType<typeof loadLiveInventoryValidationSnapshot>>
      >();
      const prePlan = await claimOverstockSelectionsForRun({
        companyId: run.company_id,
        runId: run.id,
        maxWeeklyPosts: policy.maxWeeklyOverstockConcepts,
        validityDays: policy.recommendationValidityDays,
        includeUat: includeOverstockUat,
        staleClaimMinutes: policy.staleClaimMinutes,
      });
      claimToken = prePlan.claimToken;

      // Revalidate each claimed SKU against live ERP stock & freshness; release invalid claims
      const validSlots = [];
      const invalidSelectionIds = new Set<string>();
      for (const slot of prePlan.slots) {
        if (!snapshotCache.has(slot.sku)) {
          try {
            snapshotCache.set(
              slot.sku,
              await loadLiveInventoryValidationSnapshot(slot.sku)
            );
          } catch {
            snapshotCache.set(slot.sku, null);
          }
        }
        const liveInv = snapshotCache.get(slot.sku) ?? null;
        const validation = evaluateInventoryAndOfferValidation({
          checkpoint: "campaign_ideation",
          sku: slot.sku,
          isOverstockPost: true,
          inventory: liveInv,
          maxStaleHours: policy.inventoryMaxStaleHours,
        });
        if (validation.blocked) {
          invalidSelectionIds.add(slot.selectionId);
          console.warn(
            `[ideation] Skipping overstock SKU ${slot.sku} (${slot.selectionId}): ${validation.summary}`
          );
          continue;
        }
        validSlots.push({
          ...slot,
          inventorySnapshot:
            slot.inventorySnapshot ??
            (liveInv
              ? {
                  sku: liveInv.sku,
                  product_name: liveInv.productName,
                  quantity_available: liveInv.quantityAvailable,
                  stock_position: liveInv.stockPosition,
                  months_of_cover: liveInv.monthsOfCover,
                }
              : null),
        });
      }

      if (invalidSelectionIds.size > 0) {
        // Claim-token-fenced release of disqualified claims back to queue
        await releaseClaimedOverstockSelections({
          companyId: run.company_id,
          runId: run.id,
          claimToken,
          selectionIds: Array.from(invalidSelectionIds),
        });
      }

      claimedSelectionIds = Array.from(
        new Set(validSlots.map((s) => s.selectionId))
      );

      if (validSlots.length > 0) {
        const slotSkus = validSlots.map((s) => s.sku);
        const productNames = await resolveProductNamesForSkus(slotSkus);
        overstockContext = {
          skus: slotSkus,
          productNames,
          postCount: validSlots.length,
          claimToken,
          strategy: validSlots[0]?.strategy ?? null,
          sourceRecommendationId: validSlots[0]?.sourceRecommendationId ?? null,
          slots: validSlots.map((slot, idx) => ({
            selectionId: slot.selectionId,
            slotIndex: slot.slotIndex,
            sku: slot.sku,
            productName: productNames[idx] ?? "",
            sourceRecommendationId: slot.sourceRecommendationId,
            strategy: slot.strategy,
            inventorySnapshot: slot.inventorySnapshot,
            promotionId: slot.promotionId,
          })),
        };
      }
    }

    const prevOutput =
      existingIdeationStep?.output_json &&
      typeof existingIdeationStep.output_json === "object"
        ? (existingIdeationStep.output_json as Record<string, unknown>)
        : null;
    const recoveredRawText =
      prevOutput?.stop_reason === "end_turn" &&
      typeof prevOutput?.raw_text === "string" &&
      prevOutput.raw_text.trim().length > 0
        ? prevOutput.raw_text
        : null;

    const concepts = await generateConcepts(
      run.company_id,
      run.id,
      brief,
      run.week_start,
      overstockContext,
      {
        budgetKey: ideationBudgetKey,
        recoveredRawText,
      }
    );

    // Post-verified, claim-token-fenced, partial-safe consumption AFTER concepts are persisted
    if (claimedSelectionIds.length > 0) {
      await consumeClaimedOverstockSelections({
        companyId: run.company_id,
        runId: run.id,
        claimToken,
        selectionIds: claimedSelectionIds,
      });
    }

    await completeStep(ideationStepId, {
      conceptsGenerated: concepts.length,
      overstockSelectionIds: claimedSelectionIds,
      overstockSelectionId: claimedSelectionIds[0] ?? null,
      budgetKey: ideationBudgetKey,
    });

    const { error: statusError } = await withSupabaseTransientRetry(
      async () =>
        await admin
          .from("content_runs")
          .update({
            status: "gate1_pending",
            updated_at: new Date().toISOString(),
          })
          .eq("id", run.id),
      { label: `markGate1Pending(${run.id})` }
    );

    if (statusError) {
      throw new Error(`Failed to update run status: ${statusError.message}`);
    }

    await startStep(run.id, "gate1_review");

    const notifSettings = await getNotificationSettings();
    if (notifSettings.gate1_email) {
      try {
        const { data: company } = await admin
          .from("companies")
          .select("name, owner_email, slug")
          .eq("id", run.company_id)
          .single();

        const { count: conceptCount } = await admin
          .from("posts")
          .select("*", { count: "exact", head: true })
          .eq("run_id", run.id)
          .eq("gate1_status", "pending");

        if (company?.owner_email && process.env.RESEND_API_KEY) {
          const resend = new Resend(process.env.RESEND_API_KEY);
          const appUrl = process.env.NEXT_PUBLIC_APP_URL ?? "http://localhost:3000";
          const allRecipients = await getNotificationRecipients(
            run.company_id,
            company.owner_email
          );

          if (allRecipients.length > 0) {
            const senderEmail = await getResendFromAddress();

            await resend.emails.send({
              from: senderEmail,
              to: allRecipients,
              subject: `Your ${conceptCount ?? 0} content concepts are ready to review`,
              html: buildGate1Email({
                companyName: company.name,
                conceptCount: conceptCount ?? 0,
                reviewUrl: `${appUrl}/dashboard/${company.slug}/approve`,
              }),
            });
          }
        }
      } catch (err) {
        console.error("[notify] Gate 1 email failed:", err);
      }
    }

    return { advanced: true, status: "gate1_pending" };
  } catch (error) {
    // Safe claim-token-fenced failure recovery: isolate each cleanup step so a
    // transient Supabase failure in one step never prevents marking the run failed.
    if (claimedSelectionIds.length > 0 || claimToken) {
      try {
        await releaseClaimedOverstockSelections({
          companyId: run.company_id,
          runId: run.id,
          claimToken,
        });
      } catch (releaseErr) {
        console.error(
          `[handlePendingRun] Failed to release overstock claims for ${run.id}:`,
          releaseErr
        );
      }
    }

    const rawExtra =
      error && typeof error === "object"
        ? (error as {
            rawArtifactPath?: string;
            rawTextPreview?: string;
            rawText?: string;
            claudeMeta?: {
              model?: string | null;
              stop_reason?: string | null;
              max_tokens?: number | null;
              input_tokens?: number | null;
              output_tokens?: number | null;
            };
          })
        : {};
    const messageLower = (
      error instanceof Error ? error.message : String(error)
    ).toLowerCase();
    const isParseError =
      Boolean(rawExtra.rawText || rawExtra.rawArtifactPath) ||
      messageLower.includes("parse structured json") ||
      messageLower.includes("not valid json") ||
      messageLower.includes("truncated");

    // 1. Independently persist the step failure (bounded transient retries inside failStep).
    try {
      await failStep(ideationStepId, error, {
        parse_failed: isParseError,
        provider_outcome_uncertain: isUncertainProviderOutcomeError(error),
        transient_network_error: isTransientNetworkError(error),
        stop_reason: rawExtra.claudeMeta?.stop_reason ?? null,
        max_tokens: rawExtra.claudeMeta?.max_tokens ?? null,
        input_tokens: rawExtra.claudeMeta?.input_tokens ?? null,
        output_tokens: rawExtra.claudeMeta?.output_tokens ?? null,
        model: rawExtra.claudeMeta?.model ?? null,
        raw_artifact_path: rawExtra.rawArtifactPath ?? null,
        raw_text_preview: rawExtra.rawTextPreview ?? null,
        // Persist enough raw text for offline recovery without a second provider call.
        raw_text:
          typeof rawExtra.rawText === "string"
            ? rawExtra.rawText.slice(0, 100_000)
            : null,
      });
    } catch (stepErr) {
      console.error(
        `[handlePendingRun] Failed to persist ideation step error for ${run.id}:`,
        stepErr
      );
    }

    // 2. Always independently attempt to persist campaign failure state even if
    // failStep threw due to a transient Supabase interruption.
    await markRunFailedSafely(run.id);

    return { advanced: false, status: "failed" };
  }
}

async function persistSuggestedScheduledAt(
  post: Pick<Post, "id" | "platform" | "suggested_time_tag">,
  run: Pick<ContentRun, "week_start">,
  brandConfig: BrandConfig
): Promise<void> {
  const admin = createAdminClient();
  const preferredTimes = parsePreferredTimes(brandConfig.preferred_times);
  const suggestedScheduledAt = buildSuggestedScheduledAt({
    weekStart: run.week_start,
    timezone: brandConfig.timezone,
    industry: normalizeIndustries(brandConfig.industry),
    timeTag: post.suggested_time_tag ?? "anytime",
    preferredTimes,
    postFrequency: brandConfig.post_frequency,
    platform: post.platform,
  });

  const { error } = await admin
    .from("posts")
    .update({
      suggested_scheduled_at: suggestedScheduledAt,
      updated_at: new Date().toISOString(),
    })
    .eq("id", post.id);

  if (error) {
    throw new Error(
      `Failed to persist suggested_scheduled_at for post ${post.id}: ${error.message}`
    );
  }
}

async function runCaptionGeneration(
  runId: string,
  post: Pick<Post, "id" | "company_id" | "platform" | "concept">
): Promise<void> {
  const captionStepId = await startStep(runId, "caption_generation", {
    postId: post.id,
  });
  try {
    await generateCaption(
      post.company_id,
      post.id,
      toPlatform(post.platform),
      post.concept ?? ""
    );
    await completeStep(captionStepId, { postId: post.id });
  } catch (err) {
    await failStep(captionStepId, err);
    await markPostFailed(post.id, err);
    throw err;
  }
}

async function runVisualProduction(
  runId: string,
  post: Post,
  brandConfig: BrandConfig
): Promise<void> {
  const visualStepId = await startStep(runId, "visual_production", {
    postId: post.id,
  });
  const contentType = normalizeContentType(post.content_type);
  try {
    const validation = await validatePostAtCheckpoint({
      post,
      checkpoint: "creative_production",
      persistHold: true,
    });
    if (validation.blocked) {
      throw new Error(
        `Offer/inventory validation hold before creative production: ${validation.summary}`
      );
    }

    await produceVisual({
      postId: post.id,
      companyId: post.company_id,
      concept: post.concept ?? "",
      contentType,
      brandConfig,
      context: {
        companyId: post.company_id,
        runId,
        postId: post.id,
      },
    });

    if (contentType === "video") {
      const admin = createAdminClient();
      const { data: afterKickoff, error: afterError } = await admin
        .from("posts")
        .select("video_operation_id, pipeline_stage, media_provider")
        .eq("id", post.id)
        .single();

      const isProgrammaticV3 =
        afterKickoff?.media_provider === "programmatic-video-v3" ||
        afterKickoff?.pipeline_stage === "ready";

      const isCinematicWorker =
        afterKickoff?.media_provider === "cinematic-kie";

      if (afterError) {
        const message = "Failed to verify video kickoff state";
        await markPostFailed(post.id, message);
        throw new Error(message);
      }

      if (isCinematicWorker) {
        // Cinematic video uses ads.video_render_jobs as its authoritative execution
        // record — it never requires a legacy Veo video_operation_id.
        if (afterKickoff.pipeline_stage !== "ready") {
          const { data: activeRenderJob, error: jobLookupError } = await (
            admin as unknown as {
              schema: (name: string) => {
                from: (table: string) => {
                  select: (cols: string) => {
                    eq: (col: string, val: string) => {
                      eq: (col: string, val: string) => {
                        order: (col: string, opts: { ascending: boolean }) => {
                          limit: (n: number) => {
                            maybeSingle: () => Promise<{
                              data: { id: string; state: string } | null;
                              error: { message: string } | null;
                            }>;
                          };
                        };
                      };
                    };
                  };
                };
              };
            }
          )
            .schema("ads")
            .from("video_render_jobs")
            .select("id, state")
            .eq("post_id", post.id)
            .eq("engine", "cinematic-kie")
            .order("created_at", { ascending: false })
            .limit(1)
            .maybeSingle();

          if (
            jobLookupError ||
            !activeRenderJob ||
            activeRenderJob.state === "failed" ||
            afterKickoff.pipeline_stage !== "producing"
          ) {
            const message =
              "Cinematic video kickoff completed without an active video render job";
            await markPostFailed(post.id, message);
            throw new Error(message);
          }
        }
      } else if (
        !isProgrammaticV3 &&
        (!afterKickoff?.video_operation_id ||
          afterKickoff.pipeline_stage !== "producing")
      ) {
        const message =
          "Video kickoff completed without a persisted operation id";
        await markPostFailed(post.id, message);
        throw new Error(message);
      }
    }

    await completeStep(visualStepId, { postId: post.id });
  } catch (err) {
    await failStep(visualStepId, err);
    await markPostFailed(post.id, err);
    throw err;
  }
}

async function runPublishing(
  runId: string,
  postId: string,
  context?: { companyId: string; runId: string }
): Promise<void> {
  const publishStepId = await startStep(runId, "publishing");
  try {
    if (context) {
      await publishPost(postId, context);
    } else {
      await publishPost(postId);
    }
    await completeStep(publishStepId, { postId });
  } catch (err) {
    await failStep(publishStepId, err);
    console.error(`[advanceRun] publish failed for ${postId}:`, err);
  }
}

async function sweepReadyApprovedPosts(runId: string): Promise<void> {
  const admin = createAdminClient();

  // Only posts with explicit publication authorization (scheduled_at set).
  const { data: readyToPublish } = await admin
    .from("posts")
    .select("*")
    .eq("run_id", runId)
    .eq("gate2_status", "approved")
    .eq("pipeline_stage", "ready")
    .not("scheduled_at", "is", null)
    .limit(3);

  if (readyToPublish && readyToPublish.length > 0) {
    for (const post of readyToPublish) {
      await runPublishing(runId, post.id);
    }
  }
}

async function handleGate1PendingRun(
  run: ContentRun,
  brandConfig: BrandConfig
): Promise<{ advanced: boolean; status: string }> {
  const admin = createAdminClient();

  const { data: ideationPost, error: ideationError } = await admin
    .from("posts")
    .select("*")
    .eq("run_id", run.id)
    .eq("gate1_status", "approved")
    .eq("pipeline_stage", "ideation")
    .order("created_at", { ascending: true })
    .limit(1)
    .maybeSingle();

  if (ideationError) {
    throw new Error(`Failed to fetch approved posts: ${ideationError.message}`);
  }

  let nextPost = ideationPost;

  if (!nextPost) {
    const { data: visualPost, error: visualError } = await admin
      .from("posts")
      .select("*")
      .eq("run_id", run.id)
      .eq("gate1_status", "approved")
      .eq("pipeline_stage", "visual")
      .order("created_at", { ascending: true })
      .limit(1)
      .maybeSingle();

    if (visualError) {
      throw new Error(
        `Failed to fetch visual-stage posts: ${visualError.message}`
      );
    }

    nextPost = visualPost;
  }

  if (!nextPost) {
    return { advanced: false, status: run.status };
  }

  if (nextPost.pipeline_stage === "ideation") {
    await runCaptionGeneration(run.id, nextPost);
  }

  await runVisualProduction(run.id, nextPost, brandConfig);

  const { data: processedPost, error: processedError } = await admin
    .from("posts")
    .select("id, platform, pipeline_stage, suggested_time_tag")
    .eq("id", nextPost.id)
    .single();

  if (processedError || !processedPost) {
    throw new Error(
      processedError?.message ??
        `Failed to fetch post ${nextPost.id} after visual production.`
    );
  }

  if (processedPost.pipeline_stage === "ready") {
    await persistSuggestedScheduledAt(processedPost, run, brandConfig);
  }

  const { data: approvedPosts, error: approvedError } = await admin
    .from("posts")
    .select("pipeline_stage")
    .eq("run_id", run.id)
    .eq("gate1_status", "approved");

  if (approvedError) {
    throw new Error(
      `Failed to check approved post stages: ${approvedError.message}`
    );
  }

  // Only terminal production outcomes may advance the run. "producing" is
  // unresolved work — treating it as complete incorrectly marks gate2 ready.
  const allProcessed =
    (approvedPosts ?? []).length > 0 &&
    (approvedPosts ?? []).every((post) =>
      ["ready", "failed"].includes(post.pipeline_stage)
    );

  if (allProcessed) {
    const { error: statusError } = await admin
      .from("content_runs")
      .update({
        status: "gate2_pending",
        updated_at: new Date().toISOString(),
      })
      .eq("id", run.id);

    if (statusError) {
      throw new Error(`Failed to update run status: ${statusError.message}`);
    }

    const gate1ReviewStep = await getStepStatus(run.id, "gate1_review");
    if (gate1ReviewStep) {
      await completeStep(gate1ReviewStep.id, { advancedTo: "gate2_pending" });
    }
    await startStep(run.id, "gate2_review");

    return { advanced: true, status: "gate2_pending" };
  }

  return { advanced: true, status: run.status };
}

async function handleGate2PendingRun(
  run: ContentRun
): Promise<{ advanced: boolean; status: string }> {
  const admin = createAdminClient();

  const { data: brandConfig, error: brandError } = await admin
    .from("brand_configs")
    .select("zernio_account_ids")
    .eq("company_id", run.company_id)
    .single();

  if (brandError || !brandConfig) {
    throw new Error(
      brandError?.message ??
        `Brand config not found for company ${run.company_id}.`
    );
  }

  const accountIds = parseZernioAccountIds(brandConfig.zernio_account_ids);

  const { data: publishCandidates, error: publishError } = await admin
    .from("posts")
    .select("id, platform")
    .eq("run_id", run.id)
    .eq("gate2_status", "approved")
    .eq("pipeline_stage", "ready")
    .not("scheduled_at", "is", null)
    .order("created_at", { ascending: true })
    .limit(3);

  if (publishError) {
    throw new Error(
      `Failed to fetch publish candidates: ${publishError.message}`
    );
  }

  if ((publishCandidates ?? []).length > 0) {
    const { error: publishingStatusError } = await admin
      .from("content_runs")
      .update({
        status: "publishing",
        updated_at: new Date().toISOString(),
      })
      .eq("id", run.id);

    if (publishingStatusError) {
      throw new Error(
        `Failed to update run status: ${publishingStatusError.message}`
      );
    }
  }

  for (const post of publishCandidates ?? []) {
    const accountId = resolveAccountIdForPlatform(accountIds, post.platform);

    if (!accountId) {
      await admin
        .from("posts")
        .update({
          pipeline_stage: "awaiting_connection",
          error_message: null,
          updated_at: new Date().toISOString(),
        })
        .eq("id", post.id);
      continue;
    }

    await runPublishing(run.id, post.id, {
      companyId: run.company_id,
      runId: run.id,
    });
  }

  const { count: remainingCount, error: remainingError } = await admin
    .from("posts")
    .select("*", { count: "exact", head: true })
    .eq("run_id", run.id)
    .eq("gate2_status", "approved")
    .not("pipeline_stage", "in", "(published,failed,rejected)");

  if (remainingError) {
    throw new Error(
      `Failed to count remaining approved posts: ${remainingError.message}`
    );
  }

  if ((remainingCount ?? 0) === 0) {
    const now = new Date().toISOString();
    const { error: statusError } = await admin
      .from("content_runs")
      .update({
        status: "complete",
        completed_at: now,
        updated_at: now,
      })
      .eq("id", run.id);

    if (statusError) {
      throw new Error(`Failed to complete run: ${statusError.message}`);
    }

    const gate2ReviewStep = await getStepStatus(run.id, "gate2_review");
    if (gate2ReviewStep) {
      await completeStep(gate2ReviewStep.id, { status: "complete" });
    }

    return { advanced: true, status: "complete" };
  }

  const nextStatus =
    (publishCandidates ?? []).length > 0 ? "publishing" : run.status;

  return { advanced: true, status: nextStatus };
}

export type CreateWeeklyRunResult = {
  runId: string;
  created: boolean;
  statusBefore: string | null;
};

export async function createWeeklyRun(
  companyId: string
): Promise<CreateWeeklyRunResult> {
  const admin = createAdminClient();
  const {
    isPhase3ControlledUatEnabled,
    getActiveControlledUatWeekStart,
    mergeControlledUatTrendBrief,
  } = await import("@/lib/phase3-uat/controlled");
  const controlledUat = isPhase3ControlledUatEnabled();
  const weekStart = controlledUat
    ? getActiveControlledUatWeekStart()
    : getWeekStartDate();
  const now = new Date().toISOString();

  const { data: existing, error: existingError } = await admin
    .from("content_runs")
    .select("id, status")
    .eq("company_id", companyId)
    .eq("week_start", weekStart)
    .maybeSingle();

  if (existingError) {
    throw new Error(
      `Failed to look up weekly run: ${existingError.message}`
    );
  }

  const created = !existing;
  const statusBefore = existing?.status ?? null;

  // Controlled UAT: always (re)assert isolation metadata.
  // Do NOT reset failed/complete → pending here — that would duplicate spend.
  if (controlledUat) {
    const { ensurePhase3ControlledUatBudgets } = await import(
      "@/lib/phase3-uat/spend"
    );
    ensurePhase3ControlledUatBudgets();

    if (existing) {
      const { data: existingFull, error: existingFullError } = await admin
        .from("content_runs")
        .select("id, trend_brief")
        .eq("id", existing.id)
        .single();
      if (existingFullError || !existingFull) {
        throw new Error(
          existingFullError?.message ??
            "Failed to load existing controlled UAT run."
        );
      }
      const priorBrief =
        existingFull.trend_brief &&
        typeof existingFull.trend_brief === "object" &&
        !Array.isArray(existingFull.trend_brief)
          ? (existingFull.trend_brief as Record<string, unknown>)
          : {
              note: "Phase 3 controlled UAT — isolated from production cron",
              campaign: "phase3-controlled-7",
            };
      const { error: uatUpdateError } = await admin
        .from("content_runs")
        .update({
          trend_brief: mergeControlledUatTrendBrief({
            ...priorBrief,
            campaign:
              typeof priorBrief.campaign === "string"
                ? priorBrief.campaign
                : "phase3-controlled-7",
          }),
          updated_at: now,
        })
        .eq("id", existing.id);
      if (uatUpdateError) {
        throw new Error(
          `Failed to refresh UAT weekly run isolation: ${uatUpdateError.message}`
        );
      }
    } else {
      const { error: uatInsertError } = await admin.from("content_runs").insert({
        company_id: companyId,
        week_start: weekStart,
        status: "pending",
        trend_brief: mergeControlledUatTrendBrief({
          note: "Phase 3 controlled UAT — isolated from production cron",
          campaign: "phase3-controlled-7",
        }),
        updated_at: now,
      });
      if (uatInsertError) {
        throw new Error(
          `Failed to create UAT weekly run: ${uatInsertError.message}`
        );
      }
    }
  } else {
    const { error: upsertError } = await admin.from("content_runs").upsert(
      {
        company_id: companyId,
        week_start: weekStart,
        status: "pending",
        updated_at: now,
      },
      {
        onConflict: "company_id,week_start",
        ignoreDuplicates: true,
      }
    );

    if (upsertError) {
      throw new Error(`Failed to ensure weekly run: ${upsertError.message}`);
    }
  }

  const { data: run, error: selectError } = await admin
    .from("content_runs")
    .select("id")
    .eq("company_id", companyId)
    .eq("week_start", weekStart)
    .single();

  if (selectError || !run) {
    throw new Error(
      selectError?.message ?? "Failed to load weekly run after upsert."
    );
  }

  return { runId: run.id, created, statusBefore };
}

export async function advanceRun(
  runId: string
): Promise<{ runId: string; status: string; advanced: boolean }> {
  const {
    chainAdvanceIfRemaining,
    clearDeferredAdvance,
    countWaitingProductionPosts,
    scheduleDeferredAdvance,
  } = await import("@/lib/agents/run-advancement");

  const lockerId = `${process.env.VERCEL_REGION ?? "local"}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const lockedRun = await acquireRunLock(runId, lockerId);

  if (!lockedRun) {
    const status = await fetchRunStatus(runId);
    // Only schedule a deduplicated deferred follow-up if genuinely WAITING
    // work exists (not merely the active worker that already holds this lock).
    // Note: when the active lock holder finishes, it always invokes
    // chainAdvanceIfRemaining automatically.
    const waitingCount = await countWaitingProductionPosts(runId);
    if (waitingCount > 0) {
      scheduleDeferredAdvance(runId, 5000, "lock_busy");
    }
    return { runId, status, advanced: false };
  }

  // Cancel any stale deferred timer once this worker owns the campaign lock.
  clearDeferredAdvance(runId, { resetAttempts: true });

  // Keep campaign lock alive across long-running video renders (Kokoro/FFmpeg).
  const lockHeartbeat = setInterval(() => {
    void renewRunLock(runId, lockerId);
  }, 120_000);

  let processedPostId: string | null = null;

  try {
    if (lockedRun.status === "complete" || lockedRun.status === "failed") {
      return { runId, status: lockedRun.status, advanced: false };
    }

    const admin = createAdminClient();
    const { data: brandConfig, error: brandError } = await admin
      .from("brand_configs")
      .select("*")
      .eq("company_id", lockedRun.company_id)
      .single();

    if (brandError || !brandConfig) {
      throw new Error(
        brandError?.message ??
          `Brand config not found for company ${lockedRun.company_id}.`
      );
    }

    let runStatus = lockedRun.status;

    const { count: stillProducing, error: stillProducingError } = await admin
      .from("posts")
      .select("*", { count: "exact", head: true })
      .eq("run_id", lockedRun.id)
      .eq("gate1_status", "approved")
      .in("pipeline_stage", ["ideation", "producing"]);

    if (stillProducingError) {
      throw new Error(
        `Failed to count posts still in production: ${stillProducingError.message}`
      );
    }

    if ((stillProducing ?? 0) > 0 && runStatus === "gate2_pending") {
      const { error: regressionError } = await admin
        .from("content_runs")
        .update({
          status: "gate1_pending",
          updated_at: new Date().toISOString(),
        })
        .eq("id", lockedRun.id);

      if (regressionError) {
        throw new Error(
          `Failed to regress run status: ${regressionError.message}`
        );
      }

      runStatus = "gate1_pending";
    }

    const { data: approvedPendingProduction, error: pendingProductionError } =
      await admin
        .from("posts")
        .select("*")
        .eq("run_id", lockedRun.id)
        .eq("gate1_status", "approved")
        .eq("pipeline_stage", "ideation")
        .is("caption", null)
        .order("created_at", { ascending: true })
        .limit(1);

    if (pendingProductionError) {
      throw new Error(
        `Failed to fetch posts pending production: ${pendingProductionError.message}`
      );
    }

    if (approvedPendingProduction && approvedPendingProduction.length > 0) {
      const post = approvedPendingProduction[0];
      processedPostId = post.id;

      try {
        await runCaptionGeneration(lockedRun.id, post);
        await runVisualProduction(lockedRun.id, post, brandConfig);
      } catch (productionError) {
        // Mark the post failed when helpers did not, then continue chaining
        // so one failure cannot permanently block later creatives.
        console.error(
          `[advanceRun] production failed for ${post.id}:`,
          productionError
        );
        const message =
          productionError instanceof Error
            ? productionError.message.slice(0, 500)
            : "Production failed.";
        await admin
          .from("posts")
          .update({
            pipeline_stage: "failed",
            error_message: message,
            updated_at: new Date().toISOString(),
          })
          .eq("id", post.id)
          .eq("gate1_status", "approved")
          .not("pipeline_stage", "in", "(ready,published)");
      }

      const { data: processedPost, error: processedError } = await admin
        .from("posts")
        .select("id, platform, pipeline_stage, suggested_time_tag")
        .eq("id", post.id)
        .single();

      if (processedError || !processedPost) {
        throw new Error(
          processedError?.message ??
            `Failed to fetch post ${post.id} after visual production.`
        );
      }

      if (processedPost.pipeline_stage === "ready") {
        await persistSuggestedScheduledAt(processedPost, lockedRun, brandConfig);
      }

      if (runStatus === "gate1_pending") {
        await sweepReadyApprovedPosts(lockedRun.id);
      }

      return {
        runId,
        status: runStatus,
        advanced: true,
      };
    }

    const activeRun: ContentRun = { ...lockedRun, status: runStatus };
    let result: { advanced: boolean; status: string };

    switch (runStatus) {
      case "pending":
        result = await handlePendingRun(activeRun, brandConfig);
        break;
      case "gate1_pending":
        result = await handleGate1PendingRun(activeRun, brandConfig);
        await sweepReadyApprovedPosts(lockedRun.id);
        break;
      case "gate2_pending":
      case "publishing":
        result = await handleGate2PendingRun(activeRun);
        await sweepReadyApprovedPosts(lockedRun.id);
        break;
      default:
        result = { advanced: false, status: runStatus };
        break;
    }

    return {
      runId,
      status: result.status,
      advanced: result.advanced,
    };
  } finally {
    clearInterval(lockHeartbeat);
    await clearRunLock(runId, lockerId);
    // Unlock then chain — eligible posts remain durable in DB across restarts.
    try {
      await chainAdvanceIfRemaining(runId, { processedPostId });
    } catch (chainErr) {
      console.error(
        `[advanceRun] chainAdvanceIfRemaining failed for ${runId}:`,
        chainErr
      );
    }
  }
}
