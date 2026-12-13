import { requireAppSession } from "@/lib/api/require-post-access";
import { apiError, apiSuccess } from "@/lib/api/response";
import { creativeApiError } from "@/lib/creative/document/api";
import { parseCreativeDocument } from "@/lib/creative/document/schema";
import {
  getCreativeDocument,
  saveCreativeDocumentDraft,
} from "@/lib/creative/document/store";
import { checkpointCreativeVersion } from "@/lib/creative/document/versions";

export const dynamic = "force-dynamic";

type RouteContext = { params: { id: string } };

export async function GET(_request: Request, context: RouteContext) {
  const access = await requireAppSession("workspace.view");
  if (!access.ok) return access.response;
  try {
    const record = await getCreativeDocument(access.companyId, context.params.id);
    if (!record) return apiError("Creative document not found.", 404);
    return apiSuccess({ document: record });
  } catch (error) {
    return creativeApiError(error);
  }
}

export async function PATCH(request: Request, context: RouteContext) {
  const access = await requireAppSession("creative.edit");
  if (!access.ok) return access.response;

  let body: { expectedRevision?: number; document?: unknown };
  try {
    body = (await request.json()) as { expectedRevision?: number; document?: unknown };
  } catch {
    return apiError("Invalid JSON body.", 400);
  }

  if (!Number.isInteger(body.expectedRevision)) {
    return apiError("expectedRevision is required.", 400);
  }
  const document = parseCreativeDocument(body.document);
  if (!document) {
    return apiError("CreativeDocument failed schema validation.", 400);
  }

  try {
    const saved = await saveCreativeDocumentDraft({
      companyId: access.companyId,
      id: context.params.id,
      expectedRevision: body.expectedRevision!,
      document,
      updatedBy: access.sessionUser.id,
    });
    await checkpointCreativeVersion({
      companyId: access.companyId,
      record: saved,
      createdBy: access.sessionUser.id,
      submitted: false,
    });
    return apiSuccess({ document: saved });
  } catch (error) {
    return creativeApiError(error);
  }
}
