import { requireAppSession } from "@/lib/api/require-post-access";
import { apiError, apiSuccess } from "@/lib/api/response";
import { creativeApiError } from "@/lib/creative/document/api";
import { restoreCreativeVersion } from "@/lib/creative/document/versions";

export const dynamic = "force-dynamic";

type RouteContext = { params: { id: string } };

export async function POST(request: Request, context: RouteContext) {
  const access = await requireAppSession("creative.edit");
  if (!access.ok) return access.response;
  let body: { versionId?: string; expectedRevision?: number };
  try {
    body = (await request.json()) as { versionId?: string; expectedRevision?: number };
  } catch {
    return apiError("Invalid JSON body.", 400);
  }
  if (!body.versionId || !Number.isInteger(body.expectedRevision)) {
    return apiError("versionId and expectedRevision are required.", 400);
  }
  try {
    const document = await restoreCreativeVersion({
      companyId: access.companyId,
      documentId: context.params.id,
      versionId: body.versionId,
      expectedRevision: body.expectedRevision!,
      restoredBy: access.sessionUser.id,
    });
    return apiSuccess({ document });
  } catch (error) {
    return creativeApiError(error);
  }
}
