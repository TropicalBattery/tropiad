import { getSessionUser } from "@/lib/auth/session";
import { canAccessOperatorTools } from "@/lib/auth/roles";
import {
  demoAutomationPausedMessage,
  isDemoMode,
  isPreviewDeployment,
  previewDeploymentBlockedMessage,
} from "@/lib/api/demo-mode";
import { apiError, apiSuccess } from "@/lib/api/response";
import { getSingleCompanyId } from "@/lib/config/single-company";
import {
  executeGenerateAdNow,
  type GenerateAdNowRequest,
} from "@/lib/overstock/generate-ad-now";
import { createStandaloneGenerateDeps } from "@/lib/overstock/standalone-deps";

export const maxDuration = 300;
export const dynamic = "force-dynamic";

/**
 * Generate one standalone static overstock advertisement.
 * Does not create a weekly campaign, consume weekly slots, or publish.
 * Durable SKU locking happens before any paid provider call.
 */
export async function POST(request: Request) {
  const sessionUser = await getSessionUser();
  if (!sessionUser || !canAccessOperatorTools(sessionUser.role)) {
    return apiError("Unauthorized", 401);
  }

  if (isPreviewDeployment()) {
    return apiError(previewDeploymentBlockedMessage(), 403);
  }
  if (isDemoMode()) {
    return apiError(demoAutomationPausedMessage(), 403);
  }

  let body: GenerateAdNowRequest;
  try {
    body = (await request.json()) as GenerateAdNowRequest;
  } catch {
    return apiError("Invalid JSON body.", 400);
  }

  const companyId = getSingleCompanyId();
  const deps = await createStandaloneGenerateDeps({
    companyId,
    operatorEmail: sessionUser.email ?? null,
  });
  const outcome = await executeGenerateAdNow(body, deps);

  if (!outcome.ok) {
    return apiError(outcome.error, outcome.httpStatus, outcome.meta);
  }
  return apiSuccess(outcome.data, outcome.httpStatus);
}
