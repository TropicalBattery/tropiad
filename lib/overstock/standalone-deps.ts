import {
  generateCaption,
  generateStandaloneOverstockConcept,
} from "@/lib/agents/copywriter";
import { produceVisual } from "@/lib/agents/visual";
import { loadOverstockPolicyConfig } from "@/lib/overstock/config";
import { loadDuplicateCheckInputs } from "@/lib/overstock/duplicates";
import {
  standaloneLockInsertPayload,
  type GenerateAdNowDeps,
  type StandaloneAdPost,
} from "@/lib/overstock/generate-ad-now";
import { loadLiveInventoryValidationSnapshot } from "@/lib/overstock/validation";
import type { StandaloneLockRow } from "@/lib/overstock/standalone-lock";
import { createAdminClient } from "@/lib/supabase/admin";
import type { BrandConfig } from "@/lib/supabase/types";
import {
  createStandaloneBudgetController,
  getStandaloneAdMaxExpenditureUsd,
  readStandaloneBudgetLedger,
  writeStandaloneBudgetSnapshot,
} from "@/lib/overstock/generate-ad-now-budget";
import { standaloneGenerateLockId } from "@/lib/overstock/standalone-lock";

const POST_SELECT =
  "id, company_id, run_id, overstock_sku, overstock_selection_id, pipeline_stage, gate1_status, gate2_status, archived_at, published_at, concept, caption, visual_prompt, image_url, featured_product_id, platform, content_type, content_category, publication_authorization_status, created_at, error_message";

function asPost(row: Record<string, unknown>): StandaloneAdPost {
  return {
    id: String(row.id),
    company_id: typeof row.company_id === "string" ? row.company_id : undefined,
    run_id: typeof row.run_id === "string" ? row.run_id : null,
    overstock_sku:
      typeof row.overstock_sku === "string" ? row.overstock_sku : null,
    overstock_selection_id:
      typeof row.overstock_selection_id === "string"
        ? row.overstock_selection_id
        : null,
    pipeline_stage: String(row.pipeline_stage ?? "ideation"),
    gate1_status: String(row.gate1_status ?? "pending"),
    gate2_status: String(row.gate2_status ?? "pending"),
    archived_at: typeof row.archived_at === "string" ? row.archived_at : null,
    published_at:
      typeof row.published_at === "string" ? row.published_at : null,
    concept: typeof row.concept === "string" ? row.concept : null,
    caption: typeof row.caption === "string" ? row.caption : null,
    visual_prompt:
      typeof row.visual_prompt === "string" ? row.visual_prompt : null,
    image_url: typeof row.image_url === "string" ? row.image_url : null,
    featured_product_id:
      typeof row.featured_product_id === "string"
        ? row.featured_product_id
        : null,
    platform: String(row.platform ?? "Instagram"),
    content_type: String(row.content_type ?? "Image"),
    content_category:
      typeof row.content_category === "string" ? row.content_category : null,
    publication_authorization_status:
      typeof row.publication_authorization_status === "string"
        ? row.publication_authorization_status
        : null,
    created_at: String(row.created_at ?? ""),
    error_message:
      typeof row.error_message === "string" ? row.error_message : null,
  };
}

export async function createStandaloneGenerateDeps(params: {
  companyId: string;
  operatorEmail: string | null;
}): Promise<GenerateAdNowDeps> {
  const admin = createAdminClient();
  const policy = await loadOverstockPolicyConfig();
  const companyId = params.companyId;

  function budgetForSku(sku: string) {
    const lockId = standaloneGenerateLockId(companyId, sku);
    return createStandaloneBudgetController({
      ceilingUsd: getStandaloneAdMaxExpenditureUsd(),
      store: {
        load: async () => {
          const { data, error } = await admin
            .from("overstock_selections")
            .select("inventory_snapshot")
            .eq("id", lockId)
            .eq("company_id", companyId)
            .maybeSingle();
          if (error) {
            throw new Error(`Failed to load standalone budget: ${error.message}`);
          }
          return readStandaloneBudgetLedger(data?.inventory_snapshot);
        },
        save: async (ledger, expectedVersion) => {
          const { data: current, error: loadError } = await admin
            .from("overstock_selections")
            .select("inventory_snapshot, status")
            .eq("id", lockId)
            .eq("company_id", companyId)
            .maybeSingle();
          if (loadError) {
            throw new Error(
              `Failed to read standalone budget before save: ${loadError.message}`
            );
          }
          if (!current || current.status !== "claiming") return false;
          const existing = readStandaloneBudgetLedger(current.inventory_snapshot);
          if (existing.version !== expectedVersion) return false;
          const { data: updated, error } = await admin
            .from("overstock_selections")
            .update({
              inventory_snapshot: writeStandaloneBudgetSnapshot(
                current.inventory_snapshot,
                ledger
              ),
            })
            .eq("id", lockId)
            .eq("company_id", companyId)
            .eq("status", "claiming")
            .filter(
              "inventory_snapshot->standalone_generate_ad_now_budget->>version",
              "eq",
              String(expectedVersion)
            )
            .select("id");
          if (error) {
            throw new Error(`Failed to save standalone budget: ${error.message}`);
          }
          return (updated ?? []).length > 0;
        },
      },
    });
  }

  return {
    companyId,
    companySlug: "tropical-battery",
    operatorEmail: params.operatorEmail,
    policy,
    loadBrand: async () => {
      const { data, error } = await admin
        .from("brand_configs")
        .select("active_platforms")
        .eq("company_id", companyId)
        .single();
      if (error || !data) {
        throw new Error(error?.message ?? "Brand config not found.");
      }
      return {
        active_platforms: Array.isArray(data.active_platforms)
          ? data.active_platforms
          : [],
      };
    },
    loadBrandConfig: async () => {
      const { data, error } = await admin
        .from("brand_configs")
        .select("*")
        .eq("company_id", companyId)
        .single();
      if (error || !data) {
        throw new Error(error?.message ?? "Brand config not found.");
      }
      return data as BrandConfig;
    },
    loadConfirmedPhoto: async (sku) => {
      const { data, error } = await admin
        .from("product_photos")
        .select(
          "id, sku, suggested_sku, match_status, active, photo_url, optimized_url, thumbnail_url"
        )
        .eq("company_id", companyId)
        .eq("match_status", "confirmed")
        .eq("active", true);
      if (error) {
        throw new Error(`Failed to load product photographs: ${error.message}`);
      }
      const skuKey = sku.trim().toUpperCase();
      const match = (data ?? []).find((photo) => {
        const keys = [photo.sku, photo.suggested_sku]
          .filter((value): value is string => Boolean(value && value.trim()))
          .map((value) => value.trim().toUpperCase());
        return keys.includes(skuKey);
      });
      return match
        ? {
            id: match.id,
            sku: match.sku,
            match_status: match.match_status,
            active: match.active,
            photo_url: match.photo_url,
            optimized_url: match.optimized_url,
            thumbnail_url: match.thumbnail_url,
          }
        : null;
    },
    loadLiveInventory: (sku) => loadLiveInventoryValidationSnapshot(sku),
    loadDuplicateInputs: loadDuplicateCheckInputs,
    findStandalonePosts: async (sku) => {
      const { data, error } = await admin
        .from("posts")
        .select(POST_SELECT)
        .eq("company_id", companyId)
        .eq("overstock_sku", sku)
        .is("run_id", null)
        .order("created_at", { ascending: false })
        .limit(20);
      if (error) {
        throw new Error(
          `Failed to load standalone advertisements: ${error.message}`
        );
      }
      return ((data ?? []) as Array<Record<string, unknown>>).map(asPost);
    },
    getLock: async (lockId) => {
      const { data, error } = await admin
        .from("overstock_selections")
        .select("id, status, claimed_at, selection_reason, skus")
        .eq("id", lockId)
        .eq("company_id", companyId)
        .maybeSingle();
      if (error) {
        throw new Error(`Failed to load standalone lock: ${error.message}`);
      }
      if (!data) return null;
      return {
        id: data.id,
        status: data.status,
        claimed_at: data.claimed_at ?? null,
        selection_reason: data.selection_reason ?? null,
        skus: Array.isArray(data.skus) ? data.skus : [],
      } satisfies StandaloneLockRow;
    },
    insertLock: async (lockParams) => {
      const { error } = await admin
        .from("overstock_selections")
        .insert(standaloneLockInsertPayload(lockParams) as never);
      if (!error) return "inserted";
      if (
        error.code === "23505" ||
        /duplicate key|unique/i.test(error.message)
      ) {
        return "conflict";
      }
      throw new Error(`Failed to acquire standalone lock: ${error.message}`);
    },
    reclaimLock: async ({
      lockId,
      claimedAt,
      allowedStatuses,
      staleBeforeIso,
    }) => {
      const reclaimable = allowedStatuses.filter((status) => status !== "claiming");
      const { data: reclaimedRows, error: reclaimError } = await admin
        .from("overstock_selections")
        .update({
          status: "claiming",
          claimed_at: claimedAt,
          claimed_by_run_id: null,
        })
        .eq("id", lockId)
        .eq("company_id", companyId)
        .in("status", reclaimable)
        .select("id");
      if (reclaimError) {
        throw new Error(
          `Failed to reclaim standalone lock: ${reclaimError.message}`
        );
      }
      if ((reclaimedRows ?? []).length > 0) return true;

      const { data: staleRows, error: staleError } = await admin
        .from("overstock_selections")
        .update({
          status: "claiming",
          claimed_at: claimedAt,
          claimed_by_run_id: null,
        })
        .eq("id", lockId)
        .eq("company_id", companyId)
        .eq("status", "claiming")
        .lt("claimed_at", staleBeforeIso)
        .select("id");
      if (staleError) {
        throw new Error(
          `Failed to reclaim stale standalone lock: ${staleError.message}`
        );
      }
      return (staleRows ?? []).length > 0;
    },
    touchLock: async (lockId, claimedAt) => {
      await admin
        .from("overstock_selections")
        .update({ claimed_at: claimedAt })
        .eq("id", lockId)
        .eq("company_id", companyId)
        .eq("status", "claiming");
    },
    markLockConsumed: async (lockId, consumedAt) => {
      await admin
        .from("overstock_selections")
        .update({
          status: "consumed",
          consumed_at: consumedAt,
          consumed_by_run_id: null,
          claimed_by_run_id: null,
          claimed_at: null,
          consumed_post_count: 1,
        })
        .eq("id", lockId)
        .eq("company_id", companyId);
    },
    cancelLock: async (lockId) => {
      await admin
        .from("overstock_selections")
        .update({
          status: "cancelled",
          claimed_at: null,
          claimed_by_run_id: null,
        })
        .eq("id", lockId)
        .eq("company_id", companyId)
        .eq("status", "claiming");
    },
    generateConcept: (conceptParams) =>
      generateStandaloneOverstockConcept({
        ...conceptParams,
        standaloneBudget: budgetForSku(conceptParams.sku),
      }),
    insertPost: async (postRow) => {
      const { data, error } = await admin
        .from("posts")
        .insert(postRow as never)
        .select(POST_SELECT)
        .single();
      if (error || !data) {
        throw new Error(
          error?.message ?? "Failed to persist standalone advertisement."
        );
      }
      return asPost(data as Record<string, unknown>);
    },
    markPostFailed: async (postId, message) => {
      await admin
        .from("posts")
        .update({
          pipeline_stage: "failed",
          error_message: message.slice(0, 500),
          updated_at: new Date().toISOString(),
        })
        .eq("id", postId)
        .eq("company_id", companyId);
    },
    generateCaption: async (cid, postId, platform, concept) => {
      const post = await admin
        .from("posts")
        .select("overstock_sku")
        .eq("id", postId)
        .eq("company_id", companyId)
        .maybeSingle();
      const sku = post.data?.overstock_sku;
      if (!sku) {
        throw new Error("Standalone caption generation requires an overstock SKU.");
      }
      await generateCaption(cid, postId, platform, concept, {
        standaloneBudget: budgetForSku(sku),
      });
    },
    produceVisual: async (visualParams) => {
      const { data: postRow, error: postError } = await admin
        .from("posts")
        .select("overstock_sku, creative_brief")
        .eq("id", visualParams.postId)
        .eq("company_id", companyId)
        .maybeSingle();
      if (postError) {
        throw new Error(postError.message);
      }
      const sku = postRow?.overstock_sku;
      if (!sku) {
        throw new Error("Standalone visual production requires an overstock SKU.");
      }
      const brief =
        postRow?.creative_brief &&
        typeof postRow.creative_brief === "object" &&
        !Array.isArray(postRow.creative_brief)
          ? {
              ...(postRow.creative_brief as Record<string, unknown>),
              background_source: "programmatic",
            }
          : { background_source: "programmatic" };
      const { error: briefError } = await admin
        .from("posts")
        .update({ creative_brief: brief })
        .eq("id", visualParams.postId)
        .eq("company_id", companyId);
      if (briefError) {
        throw new Error(briefError.message);
      }
      await produceVisual({
        postId: visualParams.postId,
        companyId: visualParams.companyId,
        concept: visualParams.concept,
        contentType: "image",
        brandConfig: visualParams.brandConfig,
        imageOnly: visualParams.imageOnly,
        context: {
          companyId: visualParams.companyId,
          postId: visualParams.postId,
          standaloneBudget: budgetForSku(sku),
        },
      });
    },
    reloadPost: async (postId) => {
      const { data, error } = await admin
        .from("posts")
        .select(POST_SELECT)
        .eq("id", postId)
        .eq("company_id", companyId)
        .maybeSingle();
      if (error) {
        throw new Error(`Failed to reload advertisement: ${error.message}`);
      }
      return data ? asPost(data as Record<string, unknown>) : null;
    },
  };
}
