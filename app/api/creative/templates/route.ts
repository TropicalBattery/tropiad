import { requireAppSession } from "@/lib/api/require-post-access";
import { apiError, apiSuccess } from "@/lib/api/response";
import { creativeApiError } from "@/lib/creative/document/api";
import {
  listCreativeTemplateRecords,
  saveCreativeTemplate,
  setCreativeTemplateActive,
} from "@/lib/creative/document/templates";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET() {
  const access = await requireAppSession("workspace.view");
  if (!access.ok) return access.response;
  try {
    const templates = await listCreativeTemplateRecords(access.companyId, true);
    return apiSuccess({ templates });
  } catch (error) {
    return creativeApiError(error);
  }
}

export async function POST(request: Request) {
  const access = await requireAppSession("creative.edit");
  if (!access.ok) return access.response;
  let body: { documentId?: string; name?: string };
  try {
    body = (await request.json()) as { documentId?: string; name?: string };
  } catch {
    return apiError("Invalid JSON body.", 400);
  }
  if (!body.documentId || !body.name) {
    return apiError("documentId and name are required.", 400);
  }
  try {
    const template = await saveCreativeTemplate({
      companyId: access.companyId,
      documentId: body.documentId,
      name: body.name,
      createdBy: access.sessionUser.id,
    });
    return apiSuccess({ template }, 201);
  } catch (error) {
    return creativeApiError(error);
  }
}

export async function PATCH(request: Request) {
  const access = await requireAppSession("creative.edit");
  if (!access.ok) return access.response;
  let body: { templateId?: string; active?: boolean };
  try {
    body = (await request.json()) as { templateId?: string; active?: boolean };
  } catch {
    return apiError("Invalid JSON body.", 400);
  }
  if (!body.templateId || typeof body.active !== "boolean") {
    return apiError("templateId and active are required.", 400);
  }
  try {
    await setCreativeTemplateActive({
      companyId: access.companyId,
      templateId: body.templateId,
      active: body.active,
      updatedBy: access.sessionUser.id,
    });
    return apiSuccess({ templateId: body.templateId, active: body.active });
  } catch (error) {
    return creativeApiError(error);
  }
}
