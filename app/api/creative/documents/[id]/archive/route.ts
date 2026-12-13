import { requireAppSession } from "@/lib/api/require-post-access";
import { apiError, apiSuccess } from "@/lib/api/response";
import { creativeApiError } from "@/lib/creative/document/api";
import { archiveCreativeDocument, getCreativeDocument } from "@/lib/creative/document/store";

export const dynamic = "force-dynamic";

type RouteContext = { params: { id: string } };

export async function POST(request: Request, context: RouteContext) {
  const access = await requireAppSession("creative.edit");
  if (!access.ok) return access.response;

  let expectedRevision: number | undefined;
  const raw = await request.text();
  if (raw.trim()) {
    try {
      const body = JSON.parse(raw) as { expectedRevision?: number };
      if (body.expectedRevision !== undefined && !Number.isInteger(body.expectedRevision)) {
        return apiError("expectedRevision must be an integer.", 400);
      }
      expectedRevision = body.expectedRevision;
    } catch {
      return apiError("Invalid JSON body.", 400);
    }
  }

  try {
    const current = await getCreativeDocument(access.companyId, context.params.id);
    if (!current) return apiError("Creative document not found.", 404);
    const archived = await archiveCreativeDocument({
      companyId: access.companyId,
      id: context.params.id,
      expectedRevision,
      archivedBy: access.sessionUser.id,
    });
    return apiSuccess({ document: archived });
  } catch (error) {
    return creativeApiError(error);
  }
}
