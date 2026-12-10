import type { AnimProfile, SceneLayer } from "@/lib/video/programmatic/v2/types";

export type LayerPose = {
  opacity: number;
  scale: number;
  offsetX: number;
  offsetY: number;
  /** Background/photo crop offset in overscale space (0–1). */
  panX: number;
  panY: number;
};

function clamp01(n: number): number {
  return Math.max(0, Math.min(1, n));
}

function easeOutCubic(t: number): number {
  return 1 - Math.pow(1 - t, 3);
}

/**
 * Evaluate layer pose at scene-local time.
 * Typography/logo layers animate opacity/slide only — never scale with background pan.
 */
export function evaluateLayerPose(
  layer: SceneLayer,
  timeSec: number,
  sceneDuration: number
): LayerPose {
  const anim = layer.animation;
  const end = anim.end ?? sceneDuration;
  const start = anim.start;
  const profile: AnimProfile = anim.profile;

  let opacity = layer.opacity;
  let scale = 1;
  let offsetX = 0;
  let offsetY = 0;
  let panX = 0;
  let panY = 0;

  if (timeSec < start - 0.001) {
    return {
      opacity: 0,
      scale: anim.fromScale ?? 1,
      offsetX: 0,
      offsetY: 0,
      panX: 0,
      panY: 0,
    };
  }

  const local = clamp01((timeSec - start) / Math.max(0.001, end - start));
  const e = easeOutCubic(local);
  const sceneT = clamp01(timeSec / Math.max(0.001, sceneDuration));

  switch (profile) {
    case "fade_in": {
      const from = anim.fromOpacity ?? 0;
      opacity = (from + (1 - from) * e) * layer.opacity;
      break;
    }
    case "fade_out":
      opacity = layer.opacity * (1 - e);
      break;
    case "slide_in_up":
      opacity = e * layer.opacity;
      offsetY = (1 - e) * 0.04;
      break;
    case "slide_in_left":
      opacity = e * layer.opacity;
      offsetX = (1 - e) * -0.08;
      break;
    case "slide_in_right":
      opacity = e * layer.opacity;
      offsetX = (1 - e) * 0.08;
      break;
    case "text_reveal":
      opacity = e * layer.opacity;
      offsetY = (1 - e) * 0.025;
      break;
    case "product_reveal":
      opacity = e * layer.opacity;
      scale = (anim.fromScale ?? 0.88) + ((anim.toScale ?? 1) - (anim.fromScale ?? 0.88)) * e;
      offsetY = (1 - e) * 0.03;
      break;
    case "gentle_scale":
      scale =
        (anim.fromScale ?? 1) +
        ((anim.toScale ?? 1.06) - (anim.fromScale ?? 1)) * sceneT;
      opacity = layer.opacity;
      break;
    case "background_parallax":
    case "photo_pan":
      panX = (anim.panX ?? 0.04) * sceneT;
      panY = (anim.panY ?? 0.02) * sceneT;
      opacity = layer.opacity;
      break;
    case "graphic_accent":
      opacity = Math.min(1, e * 1.2) * layer.opacity;
      scale = 0.92 + 0.08 * e;
      break;
    case "none":
    default:
      opacity = layer.opacity;
      break;
  }

  if (timeSec > end && (profile === "fade_in" || profile === "text_reveal")) {
    opacity = layer.opacity;
  }

  return { opacity, scale, offsetX, offsetY, panX, panY };
}
