/**
 * Content-type capability gates (Phase 3).
 * Video: disabled until an approved production path replaces retired Veo.
 * Carousel: multi-slide Sharp/SVG engine exists; enable via CREATIVE_CAROUSEL_ENABLED.
 */

function envFlag(name: string, defaultValue: boolean): boolean {
  const raw = process.env[name];
  if (raw == null || raw.trim() === "") {
    return defaultValue;
  }
  const normalized = raw.trim().toLowerCase();
  if (["1", "true", "yes", "on"].includes(normalized)) {
    return true;
  }
  if (["0", "false", "no", "off"].includes(normalized)) {
    return false;
  }
  return defaultValue;
}

/** Default false until a supported video model is configured in a later phase. */
export function isVideoProductionEnabled(): boolean {
  return envFlag("CREATIVE_VIDEO_ENABLED", false);
}

/**
 * Multi-slide carousel production (Sharp/SVG). Default false until migration
 * review and local acceptance; set CREATIVE_CAROUSEL_ENABLED=true to enable.
 */
export function isCarouselProductionEnabled(): boolean {
  return envFlag("CREATIVE_CAROUSEL_ENABLED", false);
}

export function videoUnavailableMessage(): string {
  return (
    process.env.CREATIVE_VIDEO_UNAVAILABLE_MESSAGE?.trim() ||
    "Video production is temporarily unavailable. The configured Veo preview model is retired; existing videos are retained."
  );
}

export function carouselUnavailableMessage(): string {
  return (
    process.env.CREATIVE_CAROUSEL_UNAVAILABLE_MESSAGE?.trim() ||
    "Multi-slide carousel production is disabled. Enable CREATIVE_CAROUSEL_ENABLED after migration review."
  );
}

/** Normalize / remap content types for new ideation inserts. */
export function coerceContentTypeForIdeation(raw: string): "Image" | "Video" | "Carousel" {
  const normalized = raw.trim().toLowerCase();
  if (normalized === "video") {
    if (!isVideoProductionEnabled()) {
      return "Image";
    }
    return "Video";
  }
  if (normalized === "carousel") {
    if (!isCarouselProductionEnabled()) {
      return "Image";
    }
    return "Carousel";
  }
  return "Image";
}
