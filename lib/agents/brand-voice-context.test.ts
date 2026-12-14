import { describe, expect, it } from "vitest";

import { buildBrandVoiceContext } from "@/lib/agents/brand-voice-context";

describe("buildBrandVoiceContext", () => {
  it("uses the existing brand voice document and tone", () => {
    const context = buildBrandVoiceContext({
      brand_voice_doc: "Speak boldly and clearly.",
      tone: "Bold",
      unique_selling_point: "Trusted Jamaican battery experts.",
      topics_to_avoid: ["invented discounts"],
    });

    expect(context).toContain("Speak boldly and clearly.");
    expect(context).toContain("Tone: Bold");
    expect(context).toContain("invented discounts");
  });

  it("falls back to the unique selling point when no voice document exists", () => {
    const context = buildBrandVoiceContext({
      brand_voice_doc: null,
      tone: "Bold",
      unique_selling_point: "Trusted Jamaican battery experts.",
      topics_to_avoid: [],
    });

    expect(context).toContain("Trusted Jamaican battery experts.");
    expect(context).toContain("None specified");
  });
});
