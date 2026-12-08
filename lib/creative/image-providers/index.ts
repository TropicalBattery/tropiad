import { generateCloudflareFluxSchnell } from "@/lib/creative/image-providers/cloudflare";
import {
  generateReplicateFluxKontext,
  generateReplicateFluxSchnell,
} from "@/lib/creative/image-providers/replicate";
import { formatProviderErrorForLog } from "@/lib/creative/image-providers/sanitize";
import {
  ImageProviderError,
  type FreeformImageRequest,
  type ImageGenerationResult,
  type ImageProviderId,
  type PremiumReferenceImageRequest,
} from "@/lib/creative/image-providers/types";
import { getCreativeGenerationPolicy } from "@/lib/creative/policy";
import { logCostEvent } from "@/lib/agents/cost-tracking";

function envFlag(name: string, defaultValue: boolean): boolean {
  const raw = process.env[name];
  if (raw == null || raw.trim() === "") return defaultValue;
  const normalized = raw.trim().toLowerCase();
  if (["1", "true", "yes", "on"].includes(normalized)) return true;
  if (["0", "false", "no", "off"].includes(normalized)) return false;
  return defaultValue;
}

export function getPrimaryImageProvider(): ImageProviderId {
  const raw = (process.env.CREATIVE_IMAGE_PRIMARY_PROVIDER ?? "cloudflare")
    .trim()
    .toLowerCase();
  if (raw === "replicate") return "replicate";
  return "cloudflare";
}

export function getFallbackImageProvider(): ImageProviderId | null {
  const raw = (process.env.CREATIVE_IMAGE_FALLBACK_PROVIDER ?? "replicate")
    .trim()
    .toLowerCase();
  if (!raw || raw === "none" || raw === "off") return null;
  if (raw === "cloudflare") return "cloudflare";
  return "replicate";
}

async function consumeProviderBudget(params: {
  provider: ImageProviderId;
  liveUat?: boolean;
  label: string;
}): Promise<void> {
  if (params.provider === "replicate-kontext") return;

  if (params.liveUat) {
    const { consumeLiveUatBudget } = await import("@/lib/live-uat/budget");
    if (params.provider === "cloudflare") {
      const budget = consumeLiveUatBudget(
        "cloudflare",
        params.label || "Live UAT Cloudflare image"
      );
      console.log(
        `[image-provider] Live UAT Cloudflare budget ${budget.cloudflare.used}/${budget.cloudflare.max}`
      );
      return;
    }
    const budget = consumeLiveUatBudget(
      "flux_schnell",
      params.label || "Live UAT Replicate Schnell"
    );
    console.log(
      `[image-provider] Live UAT Replicate budget ${budget.flux_schnell.used}/${budget.flux_schnell.max}`
    );
    return;
  }

  if (params.provider === "cloudflare") {
    // Ordinary (non-UAT) Cloudflare uses the same Schnell-style ceiling file optionally.
    // Prefer dedicated env max when set; otherwise no ordinary file budget beyond policy.
    return;
  }

  const { consumeSchnellBudget } = await import("@/lib/creative/schnell-budget");
  const budget = consumeSchnellBudget("Replicate Flux Schnell");
  console.log(
    `[image-provider] Replicate Schnell budget now ${budget.used}/${budget.max}`
  );
}

async function logAttempt(params: {
  companyId: string;
  postId: string;
  runId?: string | null;
  provider: "cloudflare" | "flux" | "composition";
  model: string;
  stepName: string;
  estimatedCostUsd: number;
}): Promise<void> {
  await logCostEvent({
    companyId: params.companyId,
    runId: params.runId ?? null,
    postId: params.postId,
    provider: params.provider,
    model: params.model,
    stepName: params.stepName,
    estimatedCostUsd: params.estimatedCostUsd,
  });
}

function canUseReplicatePaidFallback(policy: ReturnType<typeof getCreativeGenerationPolicy>) {
  return (
    policy.replicateFallbackEnabled &&
    policy.replicatePaidFallbackAuthorized &&
    policy.fluxSchnellEnabled
  );
}

/**
 * Primary static AI image path: Cloudflare first (when configured), gated Replicate fallback.
 * Does not silently succeed without an AI image.
 */
export async function generateFreeformAiImage(
  request: FreeformImageRequest
): Promise<ImageGenerationResult> {
  const policy = getCreativeGenerationPolicy();
  const primary = getPrimaryImageProvider();
  const fallback = getFallbackImageProvider();

  const cloudflareEnabled =
    policy.cloudflareEnabled && envFlag("CREATIVE_CLOUDFLARE_ENABLED", true);

  const attempts: ImageProviderId[] = [];
  if (primary === "cloudflare" && cloudflareEnabled) {
    attempts.push("cloudflare");
  } else if (primary === "replicate" && policy.fluxSchnellEnabled) {
    attempts.push("replicate");
  } else if (cloudflareEnabled) {
    attempts.push("cloudflare");
  } else if (policy.fluxSchnellEnabled) {
    attempts.push("replicate");
  }

  if (attempts.length === 0) {
    throw new ImageProviderError(
      "No static AI image provider is enabled (Cloudflare/Replicate).",
      { code: "disabled", provider: "unknown" }
    );
  }

  let lastError: ImageProviderError | null = null;

  for (let i = 0; i < attempts.length; i += 1) {
    const provider = attempts[i];
    try {
      await consumeProviderBudget({
        provider,
        liveUat: request.liveUat,
        label: `${provider} freeform`,
      });
    } catch (error) {
      throw error instanceof ImageProviderError
        ? error
        : new ImageProviderError(
            error instanceof Error ? error.message : String(error),
            { code: "budget", provider }
          );
    }

    try {
      const result =
        provider === "cloudflare"
          ? await generateCloudflareFluxSchnell(request)
          : await generateReplicateFluxSchnell(request);

      await logAttempt({
        companyId: request.companyId,
        postId: request.postId,
        runId: request.runId,
        provider: provider === "cloudflare" ? "cloudflare" : "flux",
        model: result.model,
        stepName: "image_generation",
        estimatedCostUsd: result.estimatedCostUsd,
      });
      return result;
    } catch (error) {
      const providerError =
        error instanceof ImageProviderError
          ? error
          : new ImageProviderError(
              error instanceof Error ? error.message : String(error),
              { code: "unknown", provider }
            );
      lastError = providerError;
      console.error(
        `[image-provider] ${provider} failed:`,
        formatProviderErrorForLog(providerError)
      );
      await logAttempt({
        companyId: request.companyId,
        postId: request.postId,
        runId: request.runId,
        provider: provider === "cloudflare" ? "cloudflare" : "flux",
        model: provider === "cloudflare" ? "cloudflare-failed" : "replicate-failed",
        stepName: "image_generation_failed",
        estimatedCostUsd: 0,
      });

      // Do not auto-retry ambiguous network failures (request may have executed).
      if (providerError.code === "ambiguous_network") {
        break;
      }
    }
  }

  // Explicit paid Replicate fallback after Cloudflare failure only.
  if (
    attempts[0] === "cloudflare" &&
    fallback === "replicate" &&
    lastError &&
    canUseReplicatePaidFallback(policy)
  ) {
    console.warn(
      "[image-provider] Attempting authorized Replicate paid fallback after Cloudflare failure."
    );
    await logAttempt({
      companyId: request.companyId,
      postId: request.postId,
      runId: request.runId,
      provider: "flux",
      model: "replicate-fallback-attempt",
      stepName: "image_generation_fallback_attempt",
      estimatedCostUsd: 0,
    });
    try {
      await consumeProviderBudget({
        provider: "replicate",
        liveUat: request.liveUat,
        label: "Replicate paid fallback",
      });
      const result = await generateReplicateFluxSchnell(request);
      await logAttempt({
        companyId: request.companyId,
        postId: request.postId,
        runId: request.runId,
        provider: "flux",
        model: result.model,
        stepName: "image_generation_fallback",
        estimatedCostUsd: result.estimatedCostUsd,
      });
      return result;
    } catch (error) {
      lastError =
        error instanceof ImageProviderError
          ? error
          : new ImageProviderError(
              error instanceof Error ? error.message : String(error),
              { code: "unknown", provider: "replicate" }
            );
      await logAttempt({
        companyId: request.companyId,
        postId: request.postId,
        runId: request.runId,
        provider: "flux",
        model: "replicate-fallback-failed",
        stepName: "image_generation_fallback_failed",
        estimatedCostUsd: 0,
      });
    }
  } else if (attempts[0] === "cloudflare" && lastError && fallback === "replicate") {
    console.warn(
      "[image-provider] Replicate fallback skipped (CREATIVE_REPLICATE_FALLBACK_ENABLED / CREATIVE_REPLICATE_PAID_FALLBACK_AUTHORIZED required)."
    );
  }

  throw (
    lastError ??
    new ImageProviderError("Static AI image generation failed.", {
      code: "unknown",
      provider: "unknown",
    })
  );
}

export async function generatePremiumReferenceAiImage(
  request: PremiumReferenceImageRequest
): Promise<ImageGenerationResult> {
  const policy = getCreativeGenerationPolicy();
  if (!policy.fluxKontextEnabled || !policy.paidImageTestingEnabled) {
    throw new ImageProviderError(
      "Premium Flux Kontext generation is disabled by policy.",
      { code: "disabled", provider: "replicate-kontext" }
    );
  }
  const result = await generateReplicateFluxKontext(request);
  await logAttempt({
    companyId: request.companyId,
    postId: request.postId,
    runId: request.runId,
    provider: "flux",
    model: result.model,
    stepName: "image_generation",
    estimatedCostUsd: result.estimatedCostUsd,
  });
  return result;
}

export {
  probeCloudflareWorkersAi,
  CLOUDFLARE_FLUX_SCHNELL_MODEL,
  estimateCloudflareFluxNeurons,
} from "@/lib/creative/image-providers/cloudflare";
export {
  ImageProviderError,
  type ImageGenerationResult,
  type ImageProviderId,
} from "@/lib/creative/image-providers/types";
