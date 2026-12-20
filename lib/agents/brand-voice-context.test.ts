import { describe, expect, it } from "vitest";

import {
  BRAND_VOICE_DOC_GUIDANCE_MAX_CHARS,
  BRAND_VOICE_DOC_PRECEDENCE_LINE,
  buildBrandVoiceContext,
  buildBrandVoiceDocGuidance,
} from "@/lib/agents/brand-voice-context";

const typedBrand = {
  brand_voice_doc: "Speak boldly and clearly.",
  tone: "Bold",
  unique_selling_point: "Trusted Jamaican battery experts.",
  topics_to_avoid: ["invented discounts"],
};

const legacyContext = [
  "Brand voice foundation:",
  "Speak boldly and clearly.",
  "",
  "Tone: Bold",
  "Topics to avoid: invented discounts",
].join("\n");

describe("buildBrandVoiceContext", () => {
  it("uses the existing brand voice document and tone", () => {
    const context = buildBrandVoiceContext(typedBrand);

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

  it("is byte-for-byte unchanged when no document summary exists", () => {
    expect(buildBrandVoiceContext(typedBrand)).toBe(legacyContext);
    expect(
      buildBrandVoiceContext({
        ...typedBrand,
        brand_voice_doc_summary: null,
        brand_voice_doc_summary_status: null,
        brand_voice_doc_filename: "voice.pdf",
      })
    ).toBe(legacyContext);
  });

  it.each(["pending", "failed"])("ignores a summary whose status is %s", (status) => {
    expect(
      buildBrandVoiceContext({
        ...typedBrand,
        brand_voice_doc_summary: "Use short sentences.",
        brand_voice_doc_summary_status: status,
        brand_voice_doc_filename: "voice.pdf",
      })
    ).toBe(legacyContext);
  });

  it("appends ready document guidance after the typed voice, with typed fields taking precedence", () => {
    const context = buildBrandVoiceContext({
      ...typedBrand,
      brand_voice_doc_summary: "Use short sentences.\n- Never promise same-day delivery.",
      brand_voice_doc_summary_status: "ready",
      brand_voice_doc_filename: "Tropical Voice.pdf",
    });

    expect(context).toBe(
      [
        "Brand voice foundation:",
        "Speak boldly and clearly.",
        "",
        "Brand voice document guidance (from uploaded Tropical Voice.pdf):",
        "Use short sentences.\n- Never promise same-day delivery.",
        "",
        "Tone: Bold",
        "Topics to avoid: invented discounts",
        BRAND_VOICE_DOC_PRECEDENCE_LINE,
      ].join("\n")
    );
  });
});

describe("buildBrandVoiceDocGuidance", () => {
  it("returns null for a blank ready summary", () => {
    expect(
      buildBrandVoiceDocGuidance({
        brand_voice_doc_summary: "   ",
        brand_voice_doc_summary_status: "ready",
        brand_voice_doc_filename: "voice.txt",
      })
    ).toBeNull();
  });

  it("truncates an oversized summary on a word boundary", () => {
    const guidance = buildBrandVoiceDocGuidance({
      brand_voice_doc_summary: "word ".repeat(1000),
      brand_voice_doc_summary_status: "ready",
      brand_voice_doc_filename: null,
    });

    expect(guidance).not.toBeNull();
    const [header, ...body] = (guidance ?? "").split("\n");
    expect(header).toBe("Brand voice document guidance (from uploaded brand voice document):");
    const summary = body.join("\n");
    expect(summary.length).toBeLessThanOrEqual(BRAND_VOICE_DOC_GUIDANCE_MAX_CHARS + 1);
    expect(summary.endsWith("word…")).toBe(true);
  });
});
