import { requireAppSession } from "@/lib/api/require-post-access";
import { apiSuccess } from "@/lib/api/response";
import { creativeApiError } from "@/lib/creative/document/api";
import { listCreativeVersions } from "@/lib/creative/document/versions";

export const dynamic = "force-dynamic";

type RouteContext = { params: { id: string } };

export async function GET(_request: Request, context: RouteContext) {
  const access = await requireAppSession("workspace.view");
  if (!access.ok) return access.response;
  try {
    const versions = await listCreativeVersions(access.companyId, context.params.id);
    return apiSuccess({ versions });
  } catch (error) {
    return creativeApiError(error);
  }
}
