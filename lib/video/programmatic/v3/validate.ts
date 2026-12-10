import { validateStoryboard as validateV2 } from "@/lib/video/programmatic/v2/validate";
import type {
  StoryboardV2,
  ValidationIssue,
  ValidationReport,
} from "@/lib/video/programmatic/v2/types";

/**
 * Extended creative/composition validation for V3.
 * Automated checks ≠ subjective advertising quality score.
 */
export function validateStoryboardV3(
  board: StoryboardV2,
  options: {
    encodedDurationSeconds?: number;
    encodedFps?: number;
    targetFps?: number;
  } = {}
): ValidationReport {
  const base = validateV2(board);
  const issues: ValidationIssue[] = [...base.issues];
  const targetFps = options.targetFps ?? 30;

  // Opening frame must not be empty — first scene needs visible product/headline/bg imagery early.
  const first = board.scenes[0];
  if (first) {
    const earlyHeadline = first.layers.find(
      (l) =>
        l.type === "headline" &&
        (l.animation.start ?? 0) <= 0.35
    );
    const earlyProduct = first.layers.find(
      (l) =>
        l.type === "product" &&
        (l.animation.start ?? 0) <= 0.35
    );
    const earlyLifestyle = first.layers.find(
      (l) =>
        l.type === "background" &&
        Boolean(l.assetId)
    );
    if (!earlyHeadline && !earlyProduct && !earlyLifestyle) {
      issues.push({
        severity: "critical",
        code: "opening_empty",
        message:
          "Opening scene has no early product, lifestyle imagery, or headline — avoid empty first frames.",
        sceneId: first.id,
      });
    }
  }

  // Scene variation: product framing / background / graphic sets should differ.
  const fingerprints = board.scenes.map((scene) => {
    const product = scene.layers.find((l) => l.type === "product");
    const bg = scene.layers.find((l) => l.type === "background");
    const graphicIds = scene.layers
      .filter((l) => l.type === "graphic")
      .map((l) => l.id)
      .sort()
      .join(",");
    return [
      product?.bounds.x.toFixed(2),
      product?.bounds.y.toFixed(2),
      product?.bounds.w.toFixed(2),
      bg?.assetId ?? bg?.gradient?.from ?? bg?.fill ?? "none",
      graphicIds,
      scene.message,
    ].join("|");
  });
  const unique = new Set(fingerprints);
  if (unique.size < Math.min(board.scenes.length, 2)) {
    issues.push({
      severity: "critical",
      code: "scene_variation",
      message:
        "Scenes are too similar — vary product framing, backgrounds, or educational graphics.",
    });
  }

  // CTA must appear and remain visible long enough on closing scene.
  const last = board.scenes[board.scenes.length - 1];
  const cta = last?.layers.find((l) => l.type === "cta");
  if (cta) {
    const visible = last.durationSeconds - (cta.animation.start ?? 0);
    if (visible < 1.5) {
      issues.push({
        severity: "critical",
        code: "cta_visibility",
        message: "CTA visible for less than 1.5s on closing scene.",
        sceneId: last.id,
        layerId: cta.id,
      });
    }
  }

  // Logo present when dark/light backgrounds vary — require logo on every scene.
  for (const scene of board.scenes) {
    if (!scene.layers.some((l) => l.type === "logo")) {
      issues.push({
        severity: "warning",
        code: "logo_missing",
        message: `Scene ${scene.id} has no logo layer — verify brand presence/contrast.`,
        sceneId: scene.id,
      });
    }
  }

  if (options.encodedDurationSeconds != null) {
    const storyboardSum = board.scenes.reduce(
      (acc, s) => acc + s.durationSeconds,
      0
    );
    const fadeBudget = 0.4 * Math.max(0, board.scenes.length - 1);
    const expected = storyboardSum - fadeBudget;
    if (Math.abs(options.encodedDurationSeconds - expected) > 1.25) {
      issues.push({
        severity: "warning",
        code: "duration_mismatch_encoded",
        message: `Encoded duration ${options.encodedDurationSeconds.toFixed(2)}s vs expected ~${expected.toFixed(2)}s (storyboard minus transitions).`,
      });
    }
  }

  if (options.encodedFps != null && options.encodedFps < targetFps - 1) {
    issues.push({
      severity: "warning",
      code: "fps_below_target",
      message: `Encoded fps ${options.encodedFps} below target ${targetFps}.`,
    });
  }

  const critical = issues.filter((i) => i.severity === "critical");
  return { ok: critical.length === 0, issues };
}
