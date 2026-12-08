"use client";

import { buildProductionProgress } from "@/lib/production/progress";
import type { ContentUxStatus } from "@/lib/content/status";
import type { Post } from "@/lib/supabase/types";
import { cn } from "@/lib/utils";

type ProductionProgressProps = {
  post: Post;
  uxStatus: ContentUxStatus;
  demoMode?: boolean;
};

export function ProductionProgress({
  post,
  uxStatus,
  demoMode = false,
}: ProductionProgressProps) {
  if (
    uxStatus !== "waiting" &&
    uxStatus !== "generating" &&
    uxStatus !== "needs_attention" &&
    post.pipeline_stage !== "producing" &&
    post.pipeline_stage !== "copywriting" &&
    post.pipeline_stage !== "visual"
  ) {
    return null;
  }

  const stages = buildProductionProgress({
    contentType: post.content_type,
    pipelineStage: post.pipeline_stage,
    uxStatus,
    hasCaption: Boolean(post.caption),
    hasImage: Boolean(post.image_url),
    hasVideo: Boolean(post.video_url),
    hasBrandedVideo: Boolean(post.branded_video_url),
    demoAutomationPaused: demoMode && uxStatus === "waiting",
  });

  return (
    <section className="space-y-2" aria-label="Production progress">
      <h4 className="micro-label">Production</h4>
      <ol className="space-y-1.5">
        {stages.map((stage) => (
          <li
            key={stage.id}
            className={cn(
              "flex items-center gap-2 text-sm",
              stage.active
                ? "font-medium text-text-primary"
                : stage.complete
                  ? "text-text-muted"
                  : "text-text-muted/70"
            )}
          >
            <span
              aria-hidden
              className={cn(
                "h-2 w-2 shrink-0 rounded-full",
                stage.active
                  ? "bg-tbc-red"
                  : stage.complete
                    ? "bg-tbc-green"
                    : "bg-border-subtle"
              )}
            />
            <span>{stage.label}</span>
            {stage.active ? (
              <span className="text-xs text-text-muted">Current</span>
            ) : null}
          </li>
        ))}
      </ol>
    </section>
  );
}
