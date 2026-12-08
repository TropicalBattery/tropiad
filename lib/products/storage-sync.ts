import { createAdminClient } from "@/lib/supabase/admin";
import { getSingleCompanyId } from "@/lib/config/single-company";
import {
  DEFAULT_SYNC_BATCH_SIZE,
  PRODUCT_ASSETS_BUCKET,
  PRODUCT_OPTIMIZED_PREFIX,
  PRODUCT_ORIGINALS_PREFIXES,
  PRODUCT_THUMBNAIL_PREFIX,
} from "@/lib/products/constants";
import { buildDerivativeStoragePath } from "@/lib/products/filename-parse";
import {
  buildImageDerivatives,
  inspectImageBuffer,
} from "@/lib/products/image-processing";
import {
  loadInventoryCatalogue,
  matchParsedFilename,
  type ImageMatchResult,
} from "@/lib/products/match-inventory";
import { parseProductFilename } from "@/lib/products/filename-parse";

export type DiscoveredStorageObject = {
  path: string;
  filename: string;
  sizeBytes: number | null;
  mimeType: string | null;
  updatedAt: string | null;
};

export type SyncPreviewItem = DiscoveredStorageObject & {
  alreadyRegistered: boolean;
  match: ImageMatchResult;
};

export type SyncPreviewResult = {
  discovered: number;
  unregistered: number;
  registered: number;
  items: SyncPreviewItem[];
  summary: {
    suggested: number;
    ambiguous: number;
    unmatched: number;
  };
};

export type SyncBatchResult = {
  runId: string;
  status: string;
  processed: number;
  registered: number;
  optimized: number;
  errors: Array<{ path: string; message: string }>;
  cursorPath: string | null;
  done: boolean;
};

type StorageListItem = {
  name: string;
  id?: string | null;
  updated_at?: string | null;
  created_at?: string | null;
  last_accessed_at?: string | null;
  metadata?: Record<string, unknown> | null;
};

async function listPrefix(
  prefix: string
): Promise<DiscoveredStorageObject[]> {
  const admin = createAdminClient();
  const results: DiscoveredStorageObject[] = [];
  let offset = 0;
  const pageSize = 100;

  for (;;) {
    const { data, error } = await admin.storage
      .from(PRODUCT_ASSETS_BUCKET)
      .list(prefix.replace(/\/$/, ""), {
        limit: pageSize,
        offset,
        sortBy: { column: "name", order: "asc" },
      });

    if (error) {
      throw new Error(`Storage list failed for ${prefix}: ${error.message}`);
    }

    const page = (data ?? []) as StorageListItem[];
    if (page.length === 0) {
      break;
    }

    for (const item of page) {
      if (!item.name || item.name.endsWith("/")) {
        continue;
      }
      // Skip folder placeholders
      if (!item.id && !item.metadata) {
        continue;
      }
      const mime =
        typeof item.metadata?.mimetype === "string"
          ? item.metadata.mimetype
          : null;
      const size =
        typeof item.metadata?.size === "number"
          ? item.metadata.size
          : typeof item.metadata?.size === "string"
            ? Number(item.metadata.size)
            : null;

      results.push({
        path: `${prefix.replace(/\/$/, "")}/${item.name}`,
        filename: item.name,
        sizeBytes: Number.isFinite(size) ? size : null,
        mimeType: mime,
        updatedAt: item.updated_at ?? item.created_at ?? null,
      });
    }

    if (page.length < pageSize) {
      break;
    }
    offset += pageSize;
  }

  return results;
}

export async function discoverOriginalProductImages(): Promise<
  DiscoveredStorageObject[]
> {
  const all: DiscoveredStorageObject[] = [];
  for (const prefix of PRODUCT_ORIGINALS_PREFIXES) {
    const page = await listPrefix(prefix);
    all.push(...page);
  }
  all.sort((a, b) => a.path.localeCompare(b.path));
  return all;
}

export async function previewStorageSync(
  companyId: string = getSingleCompanyId()
): Promise<SyncPreviewResult> {
  const admin = createAdminClient();
  const discovered = await discoverOriginalProductImages();
  const catalogue = await loadInventoryCatalogue();

  const { data: existing, error } = await admin
    .from("product_photos")
    .select("original_storage_path")
    .eq("company_id", companyId)
    .not("original_storage_path", "is", null);

  if (error) {
    throw new Error(`Failed to load registered photos: ${error.message}`);
  }

  const registeredPaths = new Set(
    (existing ?? [])
      .map((row) => row.original_storage_path)
      .filter((value): value is string => Boolean(value))
  );

  const items: SyncPreviewItem[] = discovered.map((item) => {
    const parsed = parseProductFilename(item.path);
    const match = matchParsedFilename(parsed, catalogue);
    return {
      ...item,
      alreadyRegistered: registeredPaths.has(item.path),
      match,
    };
  });

  return {
    discovered: items.length,
    registered: items.filter((item) => item.alreadyRegistered).length,
    unregistered: items.filter((item) => !item.alreadyRegistered).length,
    items,
    summary: {
      suggested: items.filter((item) => item.match.matchStatus === "suggested")
        .length,
      ambiguous: items.filter((item) => item.match.matchStatus === "ambiguous")
        .length,
      unmatched: items.filter((item) => item.match.matchStatus === "unmatched")
        .length,
    },
  };
}

async function downloadOriginal(path: string): Promise<{
  buffer: Buffer;
  mimeType: string | null;
}> {
  const admin = createAdminClient();
  const { data, error } = await admin.storage
    .from(PRODUCT_ASSETS_BUCKET)
    .download(path);

  if (error || !data) {
    throw new Error(error?.message ?? "Download failed");
  }

  const buffer = Buffer.from(await data.arrayBuffer());
  return { buffer, mimeType: data.type || null };
}

async function uploadDerivative(
  path: string,
  buffer: Buffer,
  contentType: string
): Promise<string> {
  const admin = createAdminClient();
  const { error } = await admin.storage.from(PRODUCT_ASSETS_BUCKET).upload(path, buffer, {
    upsert: true,
    contentType,
  });
  if (error) {
    throw new Error(`Derivative upload failed (${path}): ${error.message}`);
  }
  const {
    data: { publicUrl },
  } = admin.storage.from(PRODUCT_ASSETS_BUCKET).getPublicUrl(path);
  return publicUrl;
}

function publicUrlFor(path: string): string {
  const admin = createAdminClient();
  const {
    data: { publicUrl },
  } = admin.storage.from(PRODUCT_ASSETS_BUCKET).getPublicUrl(path);
  return publicUrl;
}

function displayNameFromMatch(match: ImageMatchResult): string {
  if (match.suggestedName) {
    return match.suggestedName;
  }
  return match.parsed.detectedIdentifier;
}

/**
 * Register metadata for a single original (no derivative generation).
 * Idempotent on (company_id, original_storage_path) when sku is null.
 */
export async function registerStorageImage(
  companyId: string,
  object: DiscoveredStorageObject,
  options?: { processDerivatives?: boolean }
): Promise<{ id: string; created: boolean }> {
  const admin = createAdminClient();
  const parsed = parseProductFilename(object.path);
  const catalogue = await loadInventoryCatalogue();
  const match = matchParsedFilename(parsed, catalogue);

  const { data: existing } = await admin
    .from("product_photos")
    .select("id, processing_status")
    .eq("company_id", companyId)
    .eq("original_storage_path", object.path)
    .is("sku", null)
    .maybeSingle();

  const photoUrl = publicUrlFor(object.path);
  const baseFields = {
    company_id: companyId,
    name: displayNameFromMatch(match),
    description: match.matchNotes,
    photo_url: photoUrl,
    active: false,
    original_storage_path: object.path,
    original_filename: object.filename,
    mime_type: object.mimeType,
    match_status: match.matchStatus,
    match_method: match.matchMethod,
    match_confidence: match.matchConfidence,
    suggested_sku: match.suggestedSku,
    alternative_skus: match.alternativeSkus,
    match_notes: match.matchNotes,
    role: "alternate" as const,
    updated_at: new Date().toISOString(),
  };

  let photoId = existing?.id ?? null;
  let created = false;

  if (existing) {
    const { error } = await admin
      .from("product_photos")
      .update(baseFields)
      .eq("id", existing.id);
    if (error) {
      throw new Error(`Failed to update product photo: ${error.message}`);
    }
  } else {
    const { data, error } = await admin
      .from("product_photos")
      .insert({
        ...baseFields,
        processing_status: "pending",
      })
      .select("id")
      .single();
    if (error || !data) {
      throw new Error(error?.message ?? "Failed to insert product photo");
    }
    photoId = data.id;
    created = true;
  }

  if (options?.processDerivatives && photoId) {
    await processPhotoDerivatives(photoId);
  }

  return { id: photoId!, created };
}

export async function processPhotoDerivatives(photoId: string): Promise<void> {
  const admin = createAdminClient();
  const { data: photo, error } = await admin
    .from("product_photos")
    .select("*")
    .eq("id", photoId)
    .single();

  if (error || !photo) {
    throw new Error(error?.message ?? "Product photo not found");
  }

  if (!photo.original_storage_path) {
    throw new Error("Product photo missing original_storage_path");
  }

  await admin
    .from("product_photos")
    .update({
      processing_status: "processing",
      processing_error: null,
      updated_at: new Date().toISOString(),
    })
    .eq("id", photoId);

  try {
    const downloaded = await downloadOriginal(photo.original_storage_path);
    const inspected = await inspectImageBuffer(
      downloaded.buffer,
      downloaded.mimeType ?? photo.mime_type
    );
    const derivatives = await buildImageDerivatives(
      downloaded.buffer,
      downloaded.mimeType ?? photo.mime_type
    );

    const optimizedPath = buildDerivativeStoragePath(
      PRODUCT_OPTIMIZED_PREFIX,
      photo.original_storage_path,
      derivatives.optimizedMimeType === "image/png" ? "png" : "jpg"
    );
    const thumbnailPath = buildDerivativeStoragePath(
      PRODUCT_THUMBNAIL_PREFIX,
      photo.original_storage_path,
      "jpg"
    );

    const optimizedUrl = await uploadDerivative(
      optimizedPath,
      derivatives.optimized,
      derivatives.optimizedMimeType
    );
    const thumbnailUrl = await uploadDerivative(
      thumbnailPath,
      derivatives.thumbnail,
      derivatives.thumbnailMimeType
    );

    const { error: updateError } = await admin
      .from("product_photos")
      .update({
        width: derivatives.width || inspected.width,
        height: derivatives.height || inspected.height,
        mime_type: inspected.mimeType,
        has_transparency: derivatives.hasTransparency,
        checksum: derivatives.checksum,
        optimized_storage_path: optimizedPath,
        thumbnail_storage_path: thumbnailPath,
        optimized_url: optimizedUrl,
        thumbnail_url: thumbnailUrl,
        processing_status: "ready",
        processing_error: null,
        processed_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      })
      .eq("id", photoId);

    if (updateError) {
      throw new Error(updateError.message);
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await admin
      .from("product_photos")
      .update({
        processing_status: "error",
        processing_error: message.slice(0, 500),
        updated_at: new Date().toISOString(),
      })
      .eq("id", photoId);
    throw err;
  }
}

/**
 * Process one bounded sync batch. Creates/resumes a sync run row.
 * Does not delete originals or DB rows.
 */
export async function runStorageSyncBatch(options?: {
  companyId?: string;
  runId?: string | null;
  batchSize?: number;
  processDerivatives?: boolean;
  /** When set, only these storage paths are processed (controlled validation). */
  onlyPaths?: string[] | null;
  /** Hard cap on total images processed for this run (one-shot controlled batch). */
  maxImages?: number | null;
}): Promise<SyncBatchResult> {
  const companyId = options?.companyId ?? getSingleCompanyId();
  const batchSize = options?.batchSize ?? DEFAULT_SYNC_BATCH_SIZE;
  const processDerivatives = options?.processDerivatives ?? true;
  const onlyPaths = options?.onlyPaths?.length
    ? new Set(options.onlyPaths)
    : null;
  const maxImages =
    typeof options?.maxImages === "number" && options.maxImages > 0
      ? options.maxImages
      : null;
  const admin = createAdminClient();

  let runId = options?.runId ?? null;
  let cursorPath: string | null = null;

  if (runId) {
    const { data: existingRun, error } = await admin
      .from("product_photo_sync_runs")
      .select("*")
      .eq("id", runId)
      .eq("company_id", companyId)
      .maybeSingle();
    if (error) {
      throw new Error(error.message);
    }
    if (!existingRun) {
      throw new Error("Sync run not found");
    }
    if (existingRun.status === "complete") {
      return {
        runId,
        status: "complete",
        processed: 0,
        registered: 0,
        optimized: 0,
        errors: [],
        cursorPath: existingRun.cursor_path,
        done: true,
      };
    }
    cursorPath = existingRun.cursor_path;
  } else {
    const { data: created, error } = await admin
      .from("product_photo_sync_runs")
      .insert({
        company_id: companyId,
        status: "running",
        mode: "storage_sync",
        batch_size: batchSize,
        started_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      })
      .select("id")
      .single();
    if (error || !created) {
      throw new Error(error?.message ?? "Failed to create sync run");
    }
    runId = created.id;
  }

  const discoveredAll = await discoverOriginalProductImages();
  const discovered = onlyPaths
    ? discoveredAll.filter((item) => onlyPaths.has(item.path))
    : discoveredAll;

  await admin
    .from("product_photo_sync_runs")
    .update({
      discovered_count: discoveredAll.length,
      status: "running",
      mode: onlyPaths || maxImages ? "storage_sync_controlled" : "storage_sync",
      stats: {
        filtered_count: discovered.length,
        only_paths: onlyPaths ? Array.from(onlyPaths) : null,
        max_images: maxImages,
      },
      updated_at: new Date().toISOString(),
    })
    .eq("id", runId);

  let remaining = discovered.filter((item) =>
    cursorPath ? item.path > cursorPath : true
  );
  if (maxImages != null) {
    const { data: runRowForCap } = await admin
      .from("product_photo_sync_runs")
      .select("processed_count")
      .eq("id", runId)
      .single();
    const already = runRowForCap?.processed_count ?? 0;
    const allowed = Math.max(0, maxImages - already);
    remaining = remaining.slice(0, allowed);
  }
  const batch = remaining.slice(0, batchSize);

  const errors: Array<{ path: string; message: string }> = [];
  let registered = 0;
  let optimized = 0;

  for (const item of batch) {
    try {
      const result = await registerStorageImage(companyId, item, {
        processDerivatives: false,
      });
      if (result.created) {
        registered += 1;
      }
      if (processDerivatives) {
        await processPhotoDerivatives(result.id);
        optimized += 1;
      }
    } catch (err) {
      errors.push({
        path: item.path,
        message: err instanceof Error ? err.message : String(err),
      });
    }
    cursorPath = item.path;
  }

  const { data: runRow } = await admin
    .from("product_photo_sync_runs")
    .select("*")
    .eq("id", runId)
    .single();

  const processedTotal = (runRow?.processed_count ?? 0) + batch.length;
  const hitMax = maxImages != null && processedTotal >= maxImages;
  const exhaustedSource = remaining.length <= batch.length;
  const done = hitMax || exhaustedSource;

  const nextStats = {
    registered_count: (runRow?.registered_count ?? 0) + registered,
    processed_count: processedTotal,
    error_count: (runRow?.error_count ?? 0) + errors.length,
    cursor_path: cursorPath,
    status: done ? "complete" : "running",
    completed_at: done ? new Date().toISOString() : null,
    last_error: errors[0]?.message ?? runRow?.last_error ?? null,
    updated_at: new Date().toISOString(),
  };

  await admin.from("product_photo_sync_runs").update(nextStats).eq("id", runId);

  return {
    runId: runId!,
    status: nextStats.status,
    processed: batch.length,
    registered,
    optimized,
    errors,
    cursorPath,
    done,
  };
}
