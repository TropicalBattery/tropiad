import { NextResponse } from "next/server";

import { requireAppSession } from "@/lib/api/require-post-access";
import { apiError } from "@/lib/api/response";
import { creativeApiError } from "@/lib/creative/document/api";
import { renderCreativeDocument } from "@/lib/creative/document/render";
import { CREATIVE_MEDIA_BUCKET, creativeDraftStoragePath } from "@/lib/creative/document/storage";
import { getCreativeDocument } from "@/lib/creative/document/store";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type RouteContext = { params: { id: string } };

export async function GET(_request: Request, context: RouteContext) {
  const access = await requireAppSession("workspace.view");
  if (!access.ok) return access.response;
  try {
    const record = await getCreativeDocument(access.companyId, context.params.id);
    if (!record) return apiError("Creative document not found.", 404);

    const rendered = await renderCreativeDocument({
      document: record.document,
      assets: { productEligible: true },
    });
    const blocking = rendered.warnings.filter((issue) => issue.severity === "error");
    if (blocking.length > 0) {
      return apiError(
        `Artwork failed validation: ${blocking.map((issue) => issue.message).join("; ")}`,
        422
      );
    }

    const path = creativeDraftStoragePath({
      companyId: access.companyId,
      documentId: record.id,
      revision: record.revision,
      kind: "final",
    });
    const admin = createAdminClient();
    const { error } = await admin.storage.from(CREATIVE_MEDIA_BUCKET).upload(path, rendered.buffer, {
      contentType: "image/jpeg",
      upsert: true,
    });
    if (error) {
      throw new Error(`Artwork upload failed: ${error.message}`);
    }

    return new NextResponse(new Uint8Array(rendered.buffer), {
      status: 200,
      headers: {
        "Content-Type": "image/jpeg",
        "Content-Disposition": `attachment; filename="creative-${record.id}.jpg"`,
        "Cache-Control": "no-store",
      },
    });
  } catch (error) {
    return creativeApiError(error);
  }
}
