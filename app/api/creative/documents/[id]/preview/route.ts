import { createHash } from "crypto";

import { requireAppSession } from "@/lib/api/require-post-access";
import { apiError, apiSuccess } from "@/lib/api/response";
import { creativeApiError } from "@/lib/creative/document/api";
import { renderCreativeDocument } from "@/lib/creative/document/render";
import { parseCreativeDocument } from "@/lib/creative/document/schema";
import { CREATIVE_MEDIA_BUCKET, creativeDraftStoragePath } from "@/lib/creative/document/storage";
import { getCreativeDocument } from "@/lib/creative/document/store";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type RouteContext = { params: { id: string } };

export async function POST(request: Request, context: RouteContext) {
  const access = await requireAppSession("creative.edit");
  if (!access.ok) return access.response;

  try {
    const record = await getCreativeDocument(access.companyId, context.params.id);
    if (!record) return apiError("Creative document not found.", 404);

    let document = record.document;
    try {
      const body = (await request.json()) as { document?: unknown };
      if (body?.document) {
        const parsed = parseCreativeDocument(body.document);
        if (!parsed) return apiError("CreativeDocument failed schema validation.", 400);
        document = parsed;
      }
    } catch {
      // Empty body uses the stored draft.
    }

    if (document.companyId !== access.companyId || document.id !== record.id) {
      return apiError("Creative document does not belong to this company draft.", 400);
    }

    const rendered = await renderCreativeDocument({
      document,
      assets: { productEligible: true },
    });

    const fingerprint = createHash("sha256")
      .update(JSON.stringify(document))
      .digest("hex")
      .slice(0, 12);
    const path = creativeDraftStoragePath({
      companyId: access.companyId,
      documentId: record.id,
      revision: record.revision,
      kind: "preview",
      fingerprint,
    });
    const admin = createAdminClient();
    const { error } = await admin.storage.from(CREATIVE_MEDIA_BUCKET).upload(path, rendered.buffer, {
      contentType: "image/jpeg",
      upsert: true,
    });
    if (error) {
      throw new Error(`Preview upload failed: ${error.message}`);
    }
    const publicUrl = admin.storage.from(CREATIVE_MEDIA_BUCKET).getPublicUrl(path).data.publicUrl;

    return apiSuccess({
      official: true,
      previewKind: "server",
      imageUrl: publicUrl,
      warnings: rendered.warnings,
      width: rendered.width,
      height: rendered.height,
      validation: rendered.document.validation,
    });
  } catch (error) {
    return creativeApiError(error);
  }
}
