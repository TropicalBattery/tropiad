// Server-only: do not import this module into client components.

import type Anthropic from "@anthropic-ai/sdk";

import { CLAUDE_MODEL, getAnthropicClient } from "@/lib/agents/config";
import {
  estimateClaudeCost,
  logCostEvent,
} from "@/lib/agents/cost-tracking";
import {
  BRAND_ASSETS_BUCKET,
  BRAND_VOICE_DOC_UNSUPPORTED_ANALYSIS_MESSAGE,
  brandVoiceDocAnalysisKind,
  type BrandVoiceDocAnalysisKind,
} from "@/lib/brandkit/assets";
import { createAdminClient } from "@/lib/supabase/admin";
import type { Database } from "@/lib/supabase/types";

export const BRAND_VOICE_DOC_SUMMARY_MAX_TOKENS = 600;
export const BRAND_VOICE_DOC_SUMMARY_STEP = "brand_voice_doc_summary";

/** Must finish well inside the upload route's 60s maxDuration. */
const CLAUDE_TIMEOUT_MS = 45_000;
/** ~75k tokens; keeps a large TXT inside the context window and the cost bounded. */
const MAX_TXT_CHARS = 300_000;
const MAX_REASON_CHARS = 300;

export type BrandVoiceDocSummaryResult =
  | {
      status: "ready";
      summary: string;
      summarizedAt: string;
      path: string;
      filename: string | null;
    }
  | {
      status: "failed";
      reason: string;
      path: string | null;
      filename: string | null;
    };

type BrandConfigUpdate = Database["ads"]["Tables"]["brand_configs"]["Update"];
type AdminClient = ReturnType<typeof createAdminClient>;

const SYSTEM_PROMPT = `You are a brand strategist preparing a social media copywriter to write for a business. You will be given the business's own brand voice document. Distil it into clear, specific instructions the copywriter can follow. Use only what the document says - do not invent rules, claims, products, or offers.`;

const USER_PROMPT = `Read the attached brand voice document and write a brand voice guide for social media, at most 250 words, written as direct instructions to a copywriter. Cover, where the document addresses them:

- Tone cues: how the brand should sound and feel.
- Vocabulary: words and phrases to use, and words and phrases to avoid.
- Do / Don't: concrete writing rules.
- Claims to avoid: anything that must not be promised, stated, or implied (for example prices, guarantees, safety or legal claims, competitor comparisons).

Omit any heading the document does not cover. Return plain text only, using short headings and "-" bullets. No preamble, no closing remarks, no code fences.`;

export function buildBrandVoiceDocBlock(
  kind: BrandVoiceDocAnalysisKind,
  bytes: Buffer,
  title: string
): { ok: true; block: Anthropic.DocumentBlockParam } | { ok: false; reason: string } {
  if (kind === "pdf") {
    return {
      ok: true,
      block: {
        type: "document",
        title,
        source: {
          type: "base64",
          media_type: "application/pdf",
          data: bytes.toString("base64"),
        },
      },
    };
  }

  const text = bytes.toString("utf8").replace(/^\uFEFF/, "").trim();
  if (!text) {
    return { ok: false, reason: "The TXT brand voice document is empty." };
  }
  return {
    ok: true,
    block: {
      type: "document",
      title,
      source: {
        type: "text",
        media_type: "text/plain",
        data: text.slice(0, MAX_TXT_CHARS),
      },
    },
  };
}

function responseText(content: Anthropic.Message["content"]): string {
  return content
    .filter((block): block is Anthropic.TextBlock => block.type === "text")
    .map((block) => block.text)
    .join("\n")
    .trim();
}

function errorReason(error: unknown, fallback: string): string {
  const message = error instanceof Error && error.message ? error.message : fallback;
  return message.length > MAX_REASON_CHARS ? `${message.slice(0, MAX_REASON_CHARS)}…` : message;
}

/**
 * Writes the outcome only while the summarized file is still the current document,
 * so a replace/remove during the Claude call is never overwritten. Never throws.
 */
async function persistOutcome(
  admin: AdminClient,
  companyId: string,
  path: string,
  update: BrandConfigUpdate
): Promise<{ ok: true } | { ok: false; reason: string }> {
  try {
    const { data, error } = await admin
      .from("brand_configs")
      .update(update)
      .eq("company_id", companyId)
      .eq("brand_voice_doc_path", path)
      .select("id");

    if (error) {
      return { ok: false, reason: `Failed to save summary status: ${error.message}` };
    }
    if (!data || data.length === 0) {
      return {
        ok: false,
        reason: "The brand voice document was replaced or removed while it was being analysed.",
      };
    }
    return { ok: true };
  } catch (error) {
    return { ok: false, reason: errorReason(error, "Failed to save summary status.") };
  }
}

async function markFailed(
  admin: AdminClient,
  companyId: string,
  path: string,
  filename: string | null,
  reason: string
): Promise<BrandVoiceDocSummaryResult> {
  const persisted = await persistOutcome(admin, companyId, path, {
    brand_voice_doc_summary: null,
    brand_voice_doc_summary_status: "failed",
    brand_voice_doc_summarized_at: null,
  });
  if (!persisted.ok) {
    console.warn(`[brand-voice-doc] ${persisted.reason}`);
  }
  console.warn(`[brand-voice-doc] Summary failed for company ${companyId}: ${reason}`);
  return { status: "failed", reason, path, filename };
}

/**
 * Summarizes the company's uploaded brand voice document (PDF/TXT) once with Claude
 * and stores the result on brand_configs. Never throws: failures are persisted as
 * status 'failed' (the uploaded document is kept) and returned to the caller.
 */
export async function summarizeBrandVoiceDoc(
  companyId: string
): Promise<BrandVoiceDocSummaryResult> {
  let admin: AdminClient;
  try {
    admin = createAdminClient();
  } catch (error) {
    return {
      status: "failed",
      reason: errorReason(error, "Database client unavailable."),
      path: null,
      filename: null,
    };
  }

  let path: string | null = null;
  let filename: string | null = null;

  try {
    const { data: config, error: readError } = await admin
      .from("brand_configs")
      .select("brand_voice_doc_path, brand_voice_doc_filename")
      .eq("company_id", companyId)
      .single();

    if (readError || !config) {
      return {
        status: "failed",
        reason: readError?.message ?? "Brand configuration not found.",
        path,
        filename,
      };
    }

    path = config.brand_voice_doc_path ?? null;
    filename = config.brand_voice_doc_filename ?? null;
    if (!path) {
      return {
        status: "failed",
        reason: "No brand voice document is uploaded.",
        path,
        filename,
      };
    }

    const kind = brandVoiceDocAnalysisKind(filename ?? path);
    if (!kind) {
      return markFailed(admin, companyId, path, filename, BRAND_VOICE_DOC_UNSUPPORTED_ANALYSIS_MESSAGE);
    }

    const { data: blob, error: downloadError } = await admin.storage
      .from(BRAND_ASSETS_BUCKET)
      .download(path);
    if (downloadError || !blob) {
      return markFailed(
        admin,
        companyId,
        path,
        filename,
        `Could not download the brand voice document: ${downloadError?.message ?? "file not found"}.`
      );
    }

    const document = buildBrandVoiceDocBlock(
      kind,
      Buffer.from(await blob.arrayBuffer()),
      filename ?? "Brand voice document"
    );
    if (!document.ok) {
      return markFailed(admin, companyId, path, filename, document.reason);
    }

    const anthropic = getAnthropicClient();
    let response: Anthropic.Message;
    try {
      response = await anthropic.messages.create(
        {
          model: CLAUDE_MODEL,
          max_tokens: BRAND_VOICE_DOC_SUMMARY_MAX_TOKENS,
          system: SYSTEM_PROMPT,
          messages: [
            {
              role: "user",
              content: [document.block, { type: "text", text: USER_PROMPT }],
            },
          ],
        },
        { timeout: CLAUDE_TIMEOUT_MS }
      );
    } catch (error) {
      return markFailed(
        admin,
        companyId,
        path,
        filename,
        `Claude could not analyse the document: ${errorReason(error, "request failed")}`
      );
    }

    if (response.usage) {
      await logCostEvent({
        companyId,
        provider: "claude",
        model: CLAUDE_MODEL,
        stepName: BRAND_VOICE_DOC_SUMMARY_STEP,
        estimatedCostUsd: estimateClaudeCost(
          response.usage.input_tokens,
          response.usage.output_tokens
        ),
      });
    }

    const summary = responseText(response.content);
    if (!summary) {
      return markFailed(admin, companyId, path, filename, "Claude returned an empty summary.");
    }

    const summarizedAt = new Date().toISOString();
    const persisted = await persistOutcome(admin, companyId, path, {
      brand_voice_doc_summary: summary,
      brand_voice_doc_summary_status: "ready",
      brand_voice_doc_summarized_at: summarizedAt,
    });
    if (!persisted.ok) {
      return markFailed(admin, companyId, path, filename, persisted.reason);
    }

    return { status: "ready", summary, summarizedAt, path, filename };
  } catch (error) {
    const reason = errorReason(error, "Brand voice document analysis failed.");
    if (path) {
      return markFailed(admin, companyId, path, filename, reason);
    }
    return { status: "failed", reason, path, filename };
  }
}
