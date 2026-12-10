import { apiError, apiSuccess } from "@/lib/api/response";
import {
  demoAutomationPausedMessage,
  isDemoMode,
  isPreviewDeployment,
  previewDeploymentBlockedMessage,
} from "@/lib/api/demo-mode";
import { isVideoProductionEnabled } from "@/lib/creative/capabilities";
import { pollVideoCompletion } from "@/lib/agents/visual";
import { createAdminClient } from "@/lib/supabase/admin";

/** Hobby ceiling is 60s; raise to 300 on Pro if video polling batches time out. */
export const maxDuration = 60;
export const dynamic = "force-dynamic";
export const fetchCache = "force-no-store";

function verifyCronAuth(request: Request): boolean {
  const authHeader = request.headers.get("authorization");
  const expected = `Bearer ${process.env.CRON_SECRET ?? ""}`;
  return Boolean(process.env.CRON_SECRET) && authHeader === expected;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

export async function GET(request: Request) {
  if (!verifyCronAuth(request)) {
    return apiError("Unauthorized", 401);
  }

  if (isPreviewDeployment()) {
    return apiSuccess({
      previewBlocked: true,
      checked: 0,
      message: previewDeploymentBlockedMessage(),
    });
  }

  if (isDemoMode()) {
    return apiSuccess({
      demoMode: true,
      checked: 0,
      message: demoAutomationPausedMessage(),
    });
  }

  if (!isVideoProductionEnabled()) {
    return apiSuccess({
      videoDisabled: true,
      checked: 0,
      message: "Video production disabled — poll skipped.",
    });
  }

  const admin = createAdminClient();
  // All producing posts: poll when video_operation_id is set; reap aged
  // null-id orphans inside pollVideoCompletion (grace threshold).
  const { data: posts, error } = await admin
    .from("posts")
    .select("id")
    .eq("pipeline_stage", "producing");

  if (error) {
    return apiError(error.message, 500);
  }

  let checked = 0;
  for (let index = 0; index < (posts ?? []).length; index += 1) {
    const post = posts![index];

    if (index > 0) {
      await delay(1000);
    }

    try {
      await pollVideoCompletion(post.id);
      checked += 1;
    } catch (pollError) {
      console.error(
        `[cron/video-poll] Post ${post.id} poll failed:`,
        pollError
      );
      checked += 1;
    }
  }

  return apiSuccess({ checked });
}
