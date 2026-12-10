import { NextRequest } from "next/server";
import { z } from "zod";

import { apiError, apiSuccess } from "@/lib/api/response";
import { assertClientCompanyAccess } from "@/lib/data/client-settings-access";
import {
  previewStorageSync,
  runStorageSyncBatch,
} from "@/lib/products/storage-sync";

export const maxDuration = 300;
export const dynamic = "force-dynamic";

type RouteContext = {
  params: { company: string };
};

const syncBodySchema = z.object({
  runId: z.string().uuid().optional().nullable(),
  batchSize: z.number().int().min(1).max(10).optional(),
  processDerivatives: z.boolean().optional(),
  onlyPaths: z.array(z.string().min(1)).max(20).optional(),
  maxImages: z.number().int().min(1).max(95).optional(),
});

export async function GET(_request: NextRequest, context: RouteContext) {
  try {
    const company = await assertClientCompanyAccess(context.params.company);
    const preview = await previewStorageSync(company.id);
    return apiSuccess({
      discovered: preview.discovered,
      registered: preview.registered,
      unregistered: preview.unregistered,
      summary: preview.summary,
      // Cap payload — full CSV is available via matching report / filtered UI list.
      items: preview.items.slice(0, 200).map((item) => ({
        path: item.path,
        filename: item.filename,
        sizeBytes: item.sizeBytes,
        mimeType: item.mimeType,
        alreadyRegistered: item.alreadyRegistered,
        matchStatus: item.match.matchStatus,
        suggestedSku: item.match.suggestedSku,
        suggestedName: item.match.suggestedName,
        detectedIdentifier: item.match.parsed.detectedIdentifier,
        polarity: item.match.parsed.polarity,
        alternatives: item.match.alternativeSkus.slice(0, 5),
        notes: item.match.matchNotes,
      })),
    });
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Failed to preview sync.";
    return apiError(message, 500);
  }
}

export async function POST(request: Request, context: RouteContext) {
  try {
    const company = await assertClientCompanyAccess(context.params.company);

    let body: unknown = {};
    try {
      body = await request.json();
    } catch {
      body = {};
    }

    const parsed = syncBodySchema.safeParse(body);
    if (!parsed.success) {
      return apiError("Invalid sync request body.", 400);
    }

    const result = await runStorageSyncBatch({
      companyId: company.id,
      runId: parsed.data.runId ?? null,
      batchSize: parsed.data.batchSize ?? 5,
      processDerivatives: parsed.data.processDerivatives ?? true,
      onlyPaths: parsed.data.onlyPaths ?? null,
      maxImages: parsed.data.maxImages ?? null,
    });

    return apiSuccess(result);
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Failed to run sync batch.";
    return apiError(message, 500);
  }
}
