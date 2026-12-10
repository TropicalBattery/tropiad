import { getSessionUser } from "@/lib/auth/session";
import { canAccessOperatorTools } from "@/lib/auth/roles";
import { apiError, apiSuccess } from "@/lib/api/response";
import { getSingleCompanyId } from "@/lib/config/single-company";
import { buildOverstockPerformanceReport } from "@/lib/overstock/performance";

export const dynamic = "force-dynamic";

/**
 * GET /api/overstock/performance
 * Read-only initial overstock performance report using existing recommendation
 * snapshots, campaign associations, and read-only public inventory information.
 */
export async function GET(request: Request) {
  const sessionUser = await getSessionUser();
  if (!sessionUser || !canAccessOperatorTools(sessionUser.role)) {
    return apiError("Unauthorized", 401);
  }

  try {
    const url = new URL(request.url);
    const windowDaysRaw = Number(url.searchParams.get("windowDays") ?? "14");
    const windowDays =
      Number.isFinite(windowDaysRaw) && windowDaysRaw >= 7 && windowDaysRaw <= 90
        ? Math.round(windowDaysRaw)
        : 14;

    const companyId = getSingleCompanyId();
    const report = await buildOverstockPerformanceReport(companyId, windowDays);
    return apiSuccess(report);
  } catch (error) {
    return apiError(
      error instanceof Error
        ? error.message
        : "Failed to build overstock performance report.",
      500
    );
  }
}
