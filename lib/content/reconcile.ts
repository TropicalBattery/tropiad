import { isLiveUatPost } from "@/lib/live-uat/isolation";
import type { Post } from "@/lib/supabase/types";

import {
  buildWorkspaceSummary,
  isPostArchived,
  selectWorkspaceBaseline,
  type WorkspaceSummaryCounts,
} from "./workspace";

/**
 * Distinguish raw database inventory from production-facing workspace inventory.
 * UAT posts must never inflate Content Workspace active counts, badges, or filters.
 */
export type InventoryReconciliation = {
  rawTotal: number;
  uatTotal: number;
  productionFacingTotal: number;
  productionWorkspace: WorkspaceSummaryCounts;
  /** Convenience: active production posts (excludes published/archived/rejected + UAT). */
  productionActive: number;
};

export function isProductionFacingPost(post: Post): boolean {
  return !isLiveUatPost(post);
}

export function partitionPostsByAudience(posts: Post[]): {
  uat: Post[];
  production: Post[];
} {
  const uat: Post[] = [];
  const production: Post[] = [];
  for (const post of posts) {
    if (isLiveUatPost(post) || post.pipeline_stage === "live_uat") {
      uat.push(post);
    } else {
      production.push(post);
    }
  }
  return { uat, production };
}

export function reconcileContentInventory(
  posts: Post[],
  options: { includeArchived?: boolean } = {}
): InventoryReconciliation {
  const { uat, production } = partitionPostsByAudience(posts);
  const productionWorkspace = buildWorkspaceSummary(production, options);

  return {
    rawTotal: posts.length,
    uatTotal: uat.length,
    productionFacingTotal: production.length,
    productionWorkspace,
    productionActive: productionWorkspace.active,
  };
}

/** Guard for workers/cron: skip UAT and soft-archived posts. */
export function shouldAdvanceInProductionWorker(post: Post): boolean {
  if (!isProductionFacingPost(post)) {
    return false;
  }
  if (isPostArchived(post)) {
    return false;
  }
  return true;
}

/** Baseline posts the Content Workspace may display (UAT always excluded). */
export function productionWorkspacePosts(
  posts: Post[],
  options: { includeArchived?: boolean } = {}
): Post[] {
  return selectWorkspaceBaseline(posts, options);
}
