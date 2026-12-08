import { describe, expect, it, beforeAll } from "vitest";
import fs from "fs";

import { parseLiveUatConceptsFromRawPayload } from "@/lib/live-uat/ideation";
import {
  detectLiveUatScenario,
  enforceLiveUatScenarioBrief,
  liveUatScenarioRequirements,
} from "@/lib/live-uat/scenario";
import { LIVE_UAT_PRODUCT_REFS } from "@/lib/live-uat/constants";

beforeAll(() => {
  // Scenario artifact tests target the archived 5-concept Phase 2.3 profile.
  process.env.CREATIVE_LIVE_UAT_PROFILE = "phase23";
});

describe("live uat scenario enforcement", () => {
  it("detects scenarios from concept titles", () => {
    expect(
      detectLiveUatScenario(
        "__PHASE23_LIVE_UAT__ DOT4 Brake Fluid Bottle Authenticity Retail Promotion"
      )
    ).toBe("B");
    expect(
      detectLiveUatScenario(
        "__PHASE23_LIVE_UAT__ AI Empty-Background Plate + Authentic Battery Composite"
      )
    ).toBe("E");
    expect(
      detectLiveUatScenario(
        "__PHASE23_LIVE_UAT__ Freeform Lifestyle Brand-Awareness Scene"
      )
    ).toBe("D");
  });

  it("requires authentic photos for A/B/E and not freeform", () => {
    for (const scenario of ["A", "B", "E"] as const) {
      const req = liveUatScenarioRequirements(scenario)!;
      expect(req.productionMode).toBe("protected_product");
      expect(req.requiresAuthenticPhoto).toBe(true);
      expect(req.featuredProductId).toBeTruthy();
    }
    expect(liveUatScenarioRequirements("D")?.productionMode).toBe(
      "freeform_generation"
    );
  });

  it("parses ideation artifact tool_use even when text is empty", () => {
    const path =
      "reports/phase2-live-uat/raw/2026-12-08T14-06-21-371Z-ideation.json";
    const raw = JSON.parse(fs.readFileSync(path, "utf8"));
    expect(raw.payload.text).toBe("");
    const concepts = parseLiveUatConceptsFromRawPayload(raw.payload);
    expect(concepts).toHaveLength(5);
    const dot4 = concepts.find((c) => c.concept.toLowerCase().includes("dot4"));
    expect(dot4?.creative_brief?.production_mode).toBe("protected_product");
    expect(dot4?.creative_brief?.headline).toMatch(/DOT4|Protect Every Stop/i);
    const empty = concepts.find((c) =>
      c.concept.toLowerCase().includes("empty-background")
    );
    const enforced = enforceLiveUatScenarioBrief(
      empty!.concept,
      empty!.creative_brief
    );
    expect(enforced.production_mode).toBe("protected_product");
    expect(enforced.background_source).toBe("ai_empty_plate");
    expect(enforced.featured_product_sku).toBeTruthy();
    expect(enforced.call_to_action).not.toMatch(/free battery/i);
    expect(LIVE_UAT_PRODUCT_REFS.battery.id).toBe(
      liveUatScenarioRequirements("E")!.featuredProductId
    );

    const dot4Concept = concepts.find((c) =>
      c.concept.toLowerCase().includes("dot4")
    )!;
    const enforcedB = enforceLiveUatScenarioBrief(
      dot4Concept.concept,
      dot4Concept.creative_brief
    );
    expect(enforcedB.headline).toMatch(/Stop with Confidence/i);
  });
});
