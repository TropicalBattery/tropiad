// Server-only: do not import this module into client components.

import { isPublishAuthorized } from "@/lib/agents/publish-authorization";
import { publishPost } from "@/lib/agents/scheduler";
import { isDemoMode, isPublishingEnabled } from "@/lib/api/demo-mode";
import {
  parseZernioAccountIds,
  resolveAccountIdForPlatform,
} from "@/lib/zernio/account-ids";
import { createAdminClient } from "@/lib/supabase/admin";

export async function recoverAwaitingConnectionPosts(): Promise<{
  checked: number;
  recovered: number;
  skippedDemo: boolean;
}> {
  if (isDemoMode() || !isPublishingEnabled()) {
    return { checked: 0, recovered: 0, skippedDemo: true };
  }

  const admin = createAdminClient();

  const { data: posts, error: postsError } = await admin
    .from("posts")
    .select(
      "id, company_id, platform, run_id, gate2_status, pipeline_stage, scheduled_at, zernio_post_id, published_at"
    )
    .eq("pipeline_stage", "awaiting_connection")
    .eq("gate2_status", "approved")
    .not("scheduled_at", "is", null);

  if (postsError) {
    throw new Error(
      `Failed to fetch awaiting connection posts: ${postsError.message}`
    );
  }

  let recovered = 0;

  for (const post of posts ?? []) {
    if (!isPublishAuthorized(post)) {
      continue;
    }
    const { data: brand, error: brandError } = await admin
      .from("brand_configs")
      .select("zernio_account_ids")
      .eq("company_id", post.company_id)
      .single();

    if (brandError || !brand) {
      continue;
    }

    const accountIds = parseZernioAccountIds(brand.zernio_account_ids);
    const accountId = resolveAccountIdForPlatform(accountIds, post.platform);

    if (!accountId) {
      continue;
    }

    try {
      await publishPost(post.id, {
        companyId: post.company_id,
        runId: post.run_id ?? undefined,
      });
      recovered += 1;
    } catch (error) {
      console.error(
        `[connection-recovery] Failed to publish post ${post.id}:`,
        error
      );
    }
  }

  return {
    checked: posts?.length ?? 0,
    recovered,
    skippedDemo: false,
  };
}
