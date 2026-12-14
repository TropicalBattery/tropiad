import { createAdminClient } from "@/lib/supabase/server";

/**
 * Badge count aligned with Approval Queue membership (excludes UAT + terminal stages).
 */
export async function getPendingApprovalCount(companyId: string): Promise<number> {
  const admin = createAdminClient();
  const { count } = await admin
    .from("posts")
    .select("*", { count: "exact", head: true })
    .eq("company_id", companyId)
    .is("archived_at", null)
    .not("pipeline_stage", "in", "(published,rejected,live_uat)")
    .not("concept", "ilike", "%__PHASE23_LIVE_UAT__%")
    .not("concept", "ilike", "%__PHASE24_VAL_UAT__%")
    .or(
      [
        "gate1_status.eq.pending",
        "and(gate2_status.eq.pending,pipeline_stage.eq.ready)",
        "and(gate1_status.eq.approved,gate2_status.eq.approved,pipeline_stage.eq.ready)",
        "and(gate1_status.eq.approved,pipeline_stage.in.(ideation,visual,producing,failed,awaiting_connection,copywriting))",
      ].join(",")
    );

  return count ?? 0;
}

export async function getAdminBottleneckCount(): Promise<number> {
  const admin = createAdminClient();
  const twentyFourHoursAgo = new Date(Date.now() - 24 * 60 * 60 * 1000);

  const { count } = await admin
    .from("posts")
    .select("*", { count: "exact", head: true })
    .not("pipeline_stage", "in", "(published,rejected,live_uat)")
    .not("concept", "ilike", "%__PHASE23_LIVE_UAT__%")
    .not("concept", "ilike", "%__PHASE24_VAL_UAT__%")
    .or("gate1_status.eq.pending,gate2_status.eq.pending")
    .lt("updated_at", twentyFourHoursAgo.toISOString());

  return count ?? 0;
}
