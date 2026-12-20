// Server-only: do not import this module into client components.

import { summarizeBrandVoiceDoc } from "@/lib/agents/brand-voice-doc";
import { writeAuditLog, type BrandkitAssetType } from "@/lib/audit/log";
import type { SessionUser } from "@/lib/auth/session";
import type { BrandVoiceDocResponse } from "@/lib/brandkit/assets";
import { readBrandVoiceDocState } from "@/lib/brandkit/server";
import type { createAdminClient } from "@/lib/supabase/server";

const ASSET_TYPE: BrandkitAssetType = "voice_doc";

export type BrandVoiceDocSummaryTrigger = "upload" | "retry";

/**
 * Runs the one-off Claude summary for the current brand voice document, audits the
 * outcome (best-effort), and returns the persisted state. Summary failures are
 * reported via summary_error, never as an error result.
 */
export async function summarizeAndAuditBrandVoiceDoc(params: {
  admin: ReturnType<typeof createAdminClient>;
  companyId: string;
  brandConfigId: string;
  sessionUser: SessionUser;
  trigger: BrandVoiceDocSummaryTrigger;
}): Promise<{ ok: true; state: BrandVoiceDocResponse } | { ok: false; error: string }> {
  const outcome = await summarizeBrandVoiceDoc(params.companyId);

  await writeAuditLog({
    actorEmail: params.sessionUser.email,
    actorRole: params.sessionUser.role,
    action: "brandkit.voice_doc_summarized",
    entityType: "brand_config",
    entityId: params.brandConfigId,
    metadata: {
      asset_type: ASSET_TYPE,
      trigger: params.trigger,
      outcome: outcome.status,
      filename: outcome.filename,
      path: outcome.path,
      reason: outcome.status === "failed" ? outcome.reason : null,
      summary_chars: outcome.status === "ready" ? outcome.summary.length : null,
    },
  });

  const current = await readBrandVoiceDocState(params.admin, params.companyId);
  if (!current.ok) {
    return { ok: false, error: current.error };
  }

  return {
    ok: true,
    state: {
      ...current.state,
      summary_error: outcome.status === "failed" ? outcome.reason : null,
    },
  };
}
