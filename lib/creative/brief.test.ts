import { describe, expect, it } from "vitest";

import {
  briefFromConceptFallback,
  parseCreativeBrief,
  preferredProductionMode,
  requiresAuthenticProductPhoto,
} from "@/lib/creative/brief";
import {
  getCreativeGenerationPolicy,
  resolveProductionMode,
} from "@/lib/creative/policy";
import {
  containsInternalCopy,
  sanitizePublicCopy,
  stripUnverifiedMarketingClaims,
} from "@/lib/creative/design-tokens";
import { escapeSvgText } from "@/lib/creative/svg";

describe("creative brief", () => {
  it("parses valid brief and rejects invented claim-only junk keys", () => {
    const ok = parseCreativeBrief({
      headline: "Power ready",
      creative_style: "premium_studio",
      production_mode: "protected_product",
      aspect_ratio: "4:5",
    });
    expect(ok?.headline).toBe("Power ready");
    expect(parseCreativeBrief({ unknown_field: true })).toBeNull();
  });

  it("does not force protected merely because a product photo exists", () => {
    expect(preferredProductionMode(null, true)).toBe("freeform_generation");
    expect(preferredProductionMode(null, false)).toBe("freeform_generation");
    expect(
      preferredProductionMode(
        {
          production_mode: "freeform_generation",
          featured_product_sku: "96MP805L",
          creative_style: "lifestyle",
        },
        true
      )
    ).toBe("freeform_generation");
    expect(
      preferredProductionMode(
        {
          featured_product_sku: "96MP805L",
          creative_style: "premium_studio",
        },
        false
      )
    ).toBe("protected_product");
    expect(
      requiresAuthenticProductPhoto({
        production_mode: "freeform_generation",
        featured_product_sku: "96MP805L",
      })
    ).toBe(false);
    expect(
      requiresAuthenticProductPhoto({
        production_mode: "protected_product",
        featured_product_sku: "96MP805L",
      })
    ).toBe(true);
  });

  it("builds concept fallback without inventing product facts", () => {
    const brief = briefFromConceptFallback({
      concept: "Showcase the Economy Line battery for weekend drivers.",
      contentCategory: "promotional",
      featuredSku: "96MP805L",
    });
    expect(brief.featured_product_sku).toBe("96MP805L");
    expect(brief.verified_product_facts).toEqual([]);
  });
});

describe("generation policy", () => {
  it("disables premium by default and falls back to protected/template", () => {
    const policy = getCreativeGenerationPolicy({
      fluxKontextEnabled: false,
      paidImageTestingEnabled: false,
    });
    const resolved = resolveProductionMode({
      requested: "premium_reference",
      hasEligibleProductPhoto: true,
      policy,
    });
    expect(resolved.selected).toBe("protected_product");
    expect(resolved.allowPaidGeneration).toBe(false);
  });

  it("keeps freeform selected when static AI is disabled (no silent template success)", () => {
    const policy = getCreativeGenerationPolicy({
      fluxSchnellEnabled: false,
      cloudflareEnabled: false,
      fluxKontextEnabled: false,
      premiumFallbackEnabled: false,
      templateBasedEnabled: true,
      paidImageTestingEnabled: false,
    });
    const resolved = resolveProductionMode({
      requested: "freeform_generation",
      hasEligibleProductPhoto: false,
      policy,
    });
    expect(resolved.selected).toBe("freeform_generation");
    expect(resolved.allowPaidGeneration).toBe(false);
  });
});

describe("svg escape", () => {
  it("escapes markup characters", () => {
    expect(escapeSvgText(`A & B <C> "x"`)).toContain("&amp;");
    expect(escapeSvgText(`A & B <C> "x"`)).toContain("&lt;");
  });
});

describe("public copy separation", () => {
  it("blocks internal validation phrases", () => {
    expect(containsInternalCopy("Opaque product photo framed cleanly")).toBe(
      true
    );
    expect(sanitizePublicCopy("Get ready for your next journey.")).toBe(
      "Get ready for your next journey."
    );
    expect(
      sanitizePublicCopy("Product photograph preserved exactly.")
    ).toBeNull();
    expect(
      stripUnverifiedMarketingClaims(
        "Get a free battery check and upgrade to a tropiAd-certified battery."
      )
    ).toBeNull();
    expect(
      stripUnverifiedMarketingClaims(
        "Jamaica's wet season is hard on batteries. Stay prepared with Economy Line power."
      )
    ).toMatch(/wet season/i);
  });
});
