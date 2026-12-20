import { createAdminClient } from "@/lib/supabase/admin";
import type { Json } from "@/lib/supabase/types";

export type AuditAction =
  | "post.published"
  | "post.gate1_approved"
  | "post.gate1_rejected"
  | "post.edited"
  | "post.gate2_approved"
  | "post.gate2_rejected"
  | "post.gate2_changes_requested"
  | "content.deleted"
  | "brandkit.asset_uploaded"
  | "brandkit.asset_removed"
  | "brandkit.voice_doc_summarized"
  | "overstock.recommendation_approved";

export type AuditEntityType =
  | "post"
  | "brand_config"
  | "overstock_recommendation";

/** Value of metadata.asset_type on brandkit.asset_uploaded / brandkit.asset_removed. */
export type BrandkitAssetType = "logo" | "voice_doc" | "reference_image";

export type WriteAuditLogInput = {
  actorEmail: string | null;
  actorRole: string | null;
  action: AuditAction;
  entityType?: AuditEntityType;
  /** Must be a uuid (ads.audit_log.entity_id is uuid). */
  entityId?: string | null;
  metadata?: { [key: string]: Json | undefined };
};

/**
 * Best-effort append to ads.audit_log via the service-role client.
 * Never throws: an audit failure must not alter or block the audited action.
 */
export async function writeAuditLog(input: WriteAuditLogInput): Promise<void> {
  try {
    const { error } = await createAdminClient()
      .from("audit_log")
      .insert({
        actor_email: input.actorEmail,
        actor_role: input.actorRole,
        action: input.action,
        entity_type: input.entityType ?? null,
        entity_id: input.entityId ?? null,
        metadata: input.metadata ?? null,
      });

    if (error) {
      console.error(`[audit] ${input.action} write failed:`, error.message);
    }
  } catch (error) {
    console.error(
      `[audit] ${input.action} write failed:`,
      error instanceof Error ? error.message : error
    );
  }
}
