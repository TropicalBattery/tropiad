import type { ContentUxStatus } from "@/lib/content/status";

/**
 * Meaningful production stages for UX — not invented percentages.
 * Only stages relevant to the selected format should be shown.
 */
export type ProductionStageId =
  | "preparing"
  | "writing_caption"
  | "generating_artwork"
  | "generating_video"
  | "producing_carousel_slides"
  | "applying_branding"
  | "validating_media"
  | "ready_for_review"
  | "paused_demo"
  | "failed";

export type ProductionStageView = {
  id: ProductionStageId;
  label: string;
  active: boolean;
  complete: boolean;
};

const STAGE_LABELS: Record<ProductionStageId, string> = {
  preparing: "Preparing content",
  writing_caption: "Writing caption",
  generating_artwork: "Generating artwork",
  generating_video: "Generating video",
  producing_carousel_slides: "Producing carousel slides",
  applying_branding: "Applying branding",
  validating_media: "Validating media",
  ready_for_review: "Ready for review",
  paused_demo: "Automation paused (demo mode)",
  failed: "Needs attention",
};

export function productionStagesForFormat(
  contentType: string
): ProductionStageId[] {
  const normalized = contentType.trim().toLowerCase();
  if (normalized === "video") {
    return [
      "preparing",
      "writing_caption",
      "generating_video",
      "applying_branding",
      "validating_media",
      "ready_for_review",
    ];
  }
  if (normalized === "carousel") {
    return [
      "preparing",
      "writing_caption",
      "producing_carousel_slides",
      "validating_media",
      "ready_for_review",
    ];
  }
  return [
    "preparing",
    "writing_caption",
    "generating_artwork",
    "validating_media",
    "ready_for_review",
  ];
}

export function deriveActiveProductionStage(params: {
  contentType: string;
  pipelineStage: string;
  uxStatus: ContentUxStatus;
  hasCaption?: boolean;
  hasImage?: boolean;
  hasVideo?: boolean;
  hasBrandedVideo?: boolean;
  demoAutomationPaused?: boolean;
}): ProductionStageId | null {
  const { pipelineStage, uxStatus } = params;

  if (uxStatus === "ready_for_review" || pipelineStage === "ready") {
    return "ready_for_review";
  }
  if (uxStatus === "needs_attention" || pipelineStage === "failed") {
    return "failed";
  }
  if (uxStatus === "waiting" && params.demoAutomationPaused) {
    return "paused_demo";
  }
  if (pipelineStage === "copywriting") {
    return "writing_caption";
  }
  if (pipelineStage === "producing" || pipelineStage === "visual") {
    const type = params.contentType.trim().toLowerCase();
    if (type === "video") {
      if (params.hasVideo && !params.hasBrandedVideo) {
        return "applying_branding";
      }
      return "generating_video";
    }
    if (type === "carousel") {
      return "producing_carousel_slides";
    }
    return "generating_artwork";
  }
  if (
    pipelineStage === "ideation" ||
    uxStatus === "waiting" ||
    uxStatus === "ideas"
  ) {
    return "preparing";
  }
  return null;
}

export function buildProductionProgress(params: {
  contentType: string;
  pipelineStage: string;
  uxStatus: ContentUxStatus;
  hasCaption?: boolean;
  hasImage?: boolean;
  hasVideo?: boolean;
  hasBrandedVideo?: boolean;
  demoAutomationPaused?: boolean;
}): ProductionStageView[] {
  const stages = productionStagesForFormat(params.contentType);
  const activeId = deriveActiveProductionStage(params);
  const activeIndex = activeId ? stages.indexOf(activeId) : -1;

  return stages.map((id, index) => ({
    id,
    label: STAGE_LABELS[id],
    active: id === activeId || (activeId === "failed" && false),
    complete:
      activeId === "ready_for_review"
        ? true
        : activeIndex >= 0
          ? index < activeIndex
          : false,
  }));
}

export function labelForProductionStage(id: ProductionStageId): string {
  return STAGE_LABELS[id];
}
