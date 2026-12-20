import { beforeEach, describe, expect, it, vi } from "vitest";

import { BRAND_VOICE_DOC_UNSUPPORTED_ANALYSIS_MESSAGE } from "@/lib/brandkit/assets";

const h = vi.hoisted(() => ({
  config: null as { brand_voice_doc_path: string | null; brand_voice_doc_filename: string | null } | null,
  download: { data: null as Blob | null, error: null as { message: string } | null },
  updates: [] as Array<Record<string, unknown>>,
  updateMatches: true,
  create: vi.fn(),
  logCostEvent: vi.fn(),
}));

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from: () => ({
      select: () => ({
        eq: () => ({
          single: async () => ({ data: h.config, error: h.config ? null : { message: "not found" } }),
        }),
      }),
      update: (payload: Record<string, unknown>) => {
        h.updates.push(payload);
        const chain = {
          eq: () => chain,
          select: async () => ({ data: h.updateMatches ? [{ id: "bc-1" }] : [], error: null }),
        };
        return chain;
      },
    }),
    storage: {
      from: () => ({ download: async () => h.download }),
    },
  }),
}));

vi.mock("@/lib/agents/config", () => ({
  CLAUDE_MODEL: "claude-test",
  getAnthropicClient: () => ({ messages: { create: h.create } }),
}));

vi.mock("@/lib/agents/cost-tracking", () => ({
  estimateClaudeCost: () => 0.0123,
  logCostEvent: h.logCostEvent,
}));

const COMPANY_ID = "46b83ebf-dd3e-495a-a0ef-aed3d0155e0c";

function claudeReply(text: string) {
  return {
    content: [{ type: "text", text }],
    usage: { input_tokens: 1000, output_tokens: 200 },
  };
}

describe("summarizeBrandVoiceDoc", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    h.updates = [];
    h.updateMatches = true;
    h.config = {
      brand_voice_doc_path: "tropical-battery/brand-voice/abc-voice.pdf",
      brand_voice_doc_filename: "Voice.pdf",
    };
    h.download = { data: new Blob([Buffer.from("%PDF-1.4 fake")]), error: null };
  });

  it("summarizes a PDF via a base64 document block, stores it as ready, and logs cost", async () => {
    h.create.mockResolvedValue(claudeReply("  Tone cues:\n- Warm and direct.  "));
    const { summarizeBrandVoiceDoc, BRAND_VOICE_DOC_SUMMARY_STEP } = await import("./brand-voice-doc");

    const result = await summarizeBrandVoiceDoc(COMPANY_ID);

    expect(result).toMatchObject({ status: "ready", summary: "Tone cues:\n- Warm and direct." });
    expect(h.create).toHaveBeenCalledTimes(1);
    const [body] = h.create.mock.calls[0];
    expect(body.max_tokens).toBe(600);
    expect(body.messages[0].content[0]).toEqual({
      type: "document",
      title: "Voice.pdf",
      source: {
        type: "base64",
        media_type: "application/pdf",
        data: Buffer.from("%PDF-1.4 fake").toString("base64"),
      },
    });
    expect(h.updates).toHaveLength(1);
    expect(h.updates[0]).toMatchObject({
      brand_voice_doc_summary: "Tone cues:\n- Warm and direct.",
      brand_voice_doc_summary_status: "ready",
    });
    expect(typeof h.updates[0].brand_voice_doc_summarized_at).toBe("string");
    expect(h.logCostEvent).toHaveBeenCalledWith({
      companyId: COMPANY_ID,
      provider: "claude",
      model: "claude-test",
      stepName: BRAND_VOICE_DOC_SUMMARY_STEP,
      estimatedCostUsd: 0.0123,
    });
  });

  it("sends TXT as a plain-text document block", async () => {
    h.config = {
      brand_voice_doc_path: "tropical-battery/brand-voice/abc-voice.txt",
      brand_voice_doc_filename: "voice.txt",
    };
    h.download = { data: new Blob(["\uFEFFBe friendly.\n"]), error: null };
    h.create.mockResolvedValue(claudeReply("Be friendly."));
    const { summarizeBrandVoiceDoc } = await import("./brand-voice-doc");

    await summarizeBrandVoiceDoc(COMPANY_ID);

    expect(h.create.mock.calls[0][0].messages[0].content[0]).toEqual({
      type: "document",
      title: "voice.txt",
      source: { type: "text", media_type: "text/plain", data: "Be friendly." },
    });
  });

  it("marks DOCX as failed with a clear reason and makes no Claude call", async () => {
    h.config = {
      brand_voice_doc_path: "tropical-battery/brand-voice/abc-voice.docx",
      brand_voice_doc_filename: "voice.docx",
    };
    const { summarizeBrandVoiceDoc } = await import("./brand-voice-doc");

    const result = await summarizeBrandVoiceDoc(COMPANY_ID);

    expect(result).toMatchObject({ status: "failed", reason: BRAND_VOICE_DOC_UNSUPPORTED_ANALYSIS_MESSAGE });
    expect(h.create).not.toHaveBeenCalled();
    expect(h.logCostEvent).not.toHaveBeenCalled();
    expect(h.updates).toEqual([
      {
        brand_voice_doc_summary: null,
        brand_voice_doc_summary_status: "failed",
        brand_voice_doc_summarized_at: null,
      },
    ]);
  });

  it("marks failed without throwing when Claude errors", async () => {
    h.create.mockRejectedValue(new Error("529 overloaded"));
    const { summarizeBrandVoiceDoc } = await import("./brand-voice-doc");

    const result = await summarizeBrandVoiceDoc(COMPANY_ID);

    expect(result.status).toBe("failed");
    expect(result.status === "failed" && result.reason).toContain("529 overloaded");
    expect(h.updates.at(-1)).toMatchObject({ brand_voice_doc_summary_status: "failed" });
  });

  it("marks failed when the download fails", async () => {
    h.download = { data: null, error: { message: "Object not found" } };
    const { summarizeBrandVoiceDoc } = await import("./brand-voice-doc");

    const result = await summarizeBrandVoiceDoc(COMPANY_ID);

    expect(result).toMatchObject({ status: "failed" });
    expect(h.create).not.toHaveBeenCalled();
    expect(h.updates.at(-1)).toMatchObject({ brand_voice_doc_summary_status: "failed" });
  });

  it("reports failure when the document was replaced during analysis", async () => {
    h.create.mockResolvedValue(claudeReply("Guidance."));
    h.updateMatches = false;
    const { summarizeBrandVoiceDoc } = await import("./brand-voice-doc");

    const result = await summarizeBrandVoiceDoc(COMPANY_ID);

    expect(result).toMatchObject({ status: "failed" });
    expect(result.status === "failed" && result.reason).toContain("replaced or removed");
  });

  it("does nothing when no document is uploaded", async () => {
    h.config = { brand_voice_doc_path: null, brand_voice_doc_filename: null };
    const { summarizeBrandVoiceDoc } = await import("./brand-voice-doc");

    const result = await summarizeBrandVoiceDoc(COMPANY_ID);

    expect(result).toMatchObject({ status: "failed", reason: "No brand voice document is uploaded." });
    expect(h.updates).toEqual([]);
    expect(h.create).not.toHaveBeenCalled();
  });
});
