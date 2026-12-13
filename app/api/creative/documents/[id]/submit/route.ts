import { requireAppSession } from "@/lib/api/require-post-access";
import { apiError, apiSuccess } from "@/lib/api/response";
import { creativeApiError } from "@/lib/creative/document/api";
import { submitCreativeDocument } from "@/lib/creative/document/submit";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type RouteContext = { params: { id: string } };

export async function POST(request: Request, context: RouteContext) {
  const access = await requireAppSession("creative.edit");
  if (!access.ok) return access.response;
  let body: { expectedRevision?: number };
  try {
    body = (await request.json()) as { expectedRevision?: number };
  } catch {
    return apiError("Invalid JSON body.", 400);
  }
  if (!Number.isInteger(body.expectedRevision)) {
    return apiError("expectedRevision is required.", 400);
  }
  try {
    const result = await submitCreativeDocument({
      companyId: access.companyId,
      documentId: context.params.id,
      expectedRevision: body.expectedRevision!,
      submittedBy: access.sessionUser.id,
    });
    return apiSuccess({
      ...result,
      published: false,
      gate2Status: "pending",
      message: "Submitted to Content Workspace for Gate 2 review. Publication is not authorized.",
    });
  } catch (error) {
    return creativeApiError(error);
  }
}
