import { generateCaption } from "@/lib/agents/copywriter";
import { generateVisual } from "@/lib/agents/visual";
import type { Post } from "@/lib/supabase/types";
import { canGenerateCaption, toCaptionPlatform } from "@/lib/utils/posts";

function logAgentError(label: string, error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`[${label}]`, message);
}

export function triggerGenerateCaption(post: Post) {
  if (!canGenerateCaption(post)) {
    logAgentError("generateCaption", "Post is missing a concept.");
    return;
  }

  void generateCaption(
    post.company_id,
    post.id,
    toCaptionPlatform(post.platform),
    post.concept
  ).catch((error) => logAgentError("generateCaption", error));
}

export function triggerGate2Revision(post: Post) {
  const isVideoWithCaption =
    post.content_type.trim().toLowerCase() === "video" &&
    Boolean((post.caption ?? "").trim());

  // Video revisions run directly through the video pipeline so social-caption
  // regeneration does not race on pipeline_stage or add Claude cost during
  // zero-credit caption-only video revisions.
  if (!isVideoWithCaption) {
    triggerGenerateCaption(post);
  }
  void generateVisual(post.id).catch((error) =>
    logAgentError("generateVisual", error)
  );
}
