import type { ProductionMode } from "@/lib/creative/types";

export type CreativeGenerationPolicy = {
  templateBasedEnabled: boolean;
  protectedCompositionEnabled: boolean;
  fluxSchnellEnabled: boolean;
  fluxKontextEnabled: boolean;
  paidImageTestingEnabled: boolean;
  premiumFallbackEnabled: boolean;
  /** When true, protected mode may request AI empty plates only with explicit opt-in. */
  protectedAiBackgroundEnabled: boolean;
  cloudflareEnabled: boolean;
  cloudflareFreeOnly: boolean;
  replicateFallbackEnabled: boolean;
  replicatePaidFallbackAuthorized: boolean;
};

function envFlag(name: string, defaultValue: boolean): boolean {
  const raw = process.env[name];
  if (raw == null || raw.trim() === "") {
    return defaultValue;
  }
  const normalized = raw.trim().toLowerCase();
  if (["1", "true", "yes", "on"].includes(normalized)) {
    return true;
  }
  if (["0", "false", "no", "off"].includes(normalized)) {
    return false;
  }
  return defaultValue;
}

/**
 * Central generation cost policy.
 * Defaults prefer free local composition + Cloudflare for static AI images.
 */
export function getCreativeGenerationPolicy(
  overrides?: Partial<CreativeGenerationPolicy>
): CreativeGenerationPolicy {
  return {
    templateBasedEnabled: envFlag("CREATIVE_TEMPLATE_ENABLED", true),
    protectedCompositionEnabled: envFlag(
      "CREATIVE_PROTECTED_COMPOSITION_ENABLED",
      true
    ),
    // Legacy Replicate Schnell toggle — still gates Replicate path / paid fallback.
    fluxSchnellEnabled: envFlag("CREATIVE_FLUX_SCHNELL_ENABLED", false),
    fluxKontextEnabled: envFlag("CREATIVE_FLUX_KONTEXT_ENABLED", false),
    paidImageTestingEnabled: envFlag("CREATIVE_PAID_IMAGE_TESTING", false),
    premiumFallbackEnabled: envFlag("CREATIVE_PREMIUM_FALLBACK", false),
    protectedAiBackgroundEnabled: envFlag(
      "CREATIVE_PROTECTED_AI_BACKGROUND",
      false
    ),
    cloudflareEnabled: envFlag("CREATIVE_CLOUDFLARE_ENABLED", true),
    cloudflareFreeOnly: envFlag("CREATIVE_CLOUDFLARE_FREE_ONLY", true),
    replicateFallbackEnabled: envFlag("CREATIVE_REPLICATE_FALLBACK_ENABLED", false),
    replicatePaidFallbackAuthorized: envFlag(
      "CREATIVE_REPLICATE_PAID_FALLBACK_AUTHORIZED",
      false
    ),
    ...overrides,
  };
}

/** True when static AI image generation (Cloudflare and/or Replicate) is available. */
export function isStaticAiImageEnabled(
  policy?: CreativeGenerationPolicy
): boolean {
  const p = policy ?? getCreativeGenerationPolicy();
  return p.cloudflareEnabled || p.fluxSchnellEnabled;
}

export function isReplicateBillingError(error: unknown): boolean {
  const message =
    error instanceof Error ? error.message.toLowerCase() : String(error).toLowerCase();
  return (
    message.includes("insufficient credit") ||
    message.includes("payment required") ||
    message.includes("billing") ||
    message.includes("quota") ||
    message.includes("402") ||
    message.includes("spend limit") ||
    message.includes("add a payment") ||
    message.includes("free limit")
  );
}

export type ModeResolution = {
  requested: ProductionMode;
  selected: ProductionMode;
  reason: string;
  allowPaidGeneration: boolean;
};

export function resolveProductionMode(params: {
  requested: ProductionMode;
  hasEligibleProductPhoto: boolean;
  policy?: CreativeGenerationPolicy;
}): ModeResolution {
  const policy = params.policy ?? getCreativeGenerationPolicy();
  const { requested, hasEligibleProductPhoto } = params;

  if (requested === "premium_reference") {
    if (!policy.fluxKontextEnabled || !policy.paidImageTestingEnabled) {
      if (hasEligibleProductPhoto && policy.protectedCompositionEnabled) {
        return {
          requested,
          selected: "protected_product",
          reason:
            "Premium reference disabled by policy; using protected product composition.",
          allowPaidGeneration: false,
        };
      }
      if (policy.templateBasedEnabled) {
        return {
          requested,
          selected: "template_based",
          reason:
            "Premium reference disabled by policy; using template-based composition.",
          allowPaidGeneration: false,
        };
      }
      return {
        requested,
        selected: "premium_reference",
        reason: "Premium reference requested but disabled and no fallback available.",
        allowPaidGeneration: false,
      };
    }
    return {
      requested,
      selected: "premium_reference",
      reason: "Premium reference explicitly enabled.",
      allowPaidGeneration: true,
    };
  }

  if (requested === "freeform_generation") {
    if (!isStaticAiImageEnabled(policy)) {
      // Do not silently rewrite AI-required freeform into template success.
      // Callers must decide whether template fallback is acceptable.
      return {
        requested,
        selected: "freeform_generation",
        reason:
          "Freeform AI requested but Cloudflare/Replicate static AI is disabled.",
        allowPaidGeneration: false,
      };
    }
    return {
      requested,
      selected: "freeform_generation",
      reason: "Freeform static AI generation permitted by policy.",
      allowPaidGeneration: true,
    };
  }

  if (requested === "protected_product") {
    if (!hasEligibleProductPhoto) {
      if (policy.templateBasedEnabled) {
        return {
          requested,
          selected: "template_based",
          reason:
            "Protected product requested but no eligible verified product photo; template fallback.",
          allowPaidGeneration: false,
        };
      }
      return {
        requested,
        selected: "protected_product",
        reason: "Protected product requested without eligible photo and no fallback.",
        allowPaidGeneration: false,
      };
    }
    if (!policy.protectedCompositionEnabled && policy.templateBasedEnabled) {
      return {
        requested,
        selected: "template_based",
        reason: "Protected composition disabled; using template-based mode.",
        allowPaidGeneration: false,
      };
    }
    return {
      requested,
      selected: "protected_product",
      reason: "Protected product composition selected.",
      allowPaidGeneration: false,
    };
  }

  // template_based
  if (!policy.templateBasedEnabled && isStaticAiImageEnabled(policy)) {
    return {
      requested,
      selected: "freeform_generation",
      reason: "Template mode disabled; falling back to freeform AI.",
      allowPaidGeneration: true,
    };
  }

  return {
    requested,
    selected: "template_based",
    reason: "Template-based composition selected.",
    allowPaidGeneration: false,
  };
}
