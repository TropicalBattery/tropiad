import { rectInsideSafeZone } from "@/lib/video/programmatic/v2/safe-zones";
import { fitTextBlock } from "@/lib/video/programmatic/v2/typography";
import type {
  StoryboardV2,
  ValidationIssue,
  ValidationReport,
} from "@/lib/video/programmatic/v2/types";

const FINISHED_AD = "finished_ad";

export function validateStoryboard(board: StoryboardV2): ValidationReport {
  const issues: ValidationIssue[] = [];
  const assets = new Map(board.assets.map((a) => [a.id, a]));
  const W = board.width;
  const H = board.height;

  let totalDur = 0;
  for (const scene of board.scenes) {
    totalDur += scene.durationSeconds;

    const types = scene.layers.map((l) => l.type);
    const logoCount = types.filter((t) => t === "logo").length;
    if (logoCount > 1) {
      issues.push({
        severity: "critical",
        code: "duplicate_logo",
        message: `Scene ${scene.id} has ${logoCount} logo layers.`,
        sceneId: scene.id,
      });
    }

    const headlines = scene.layers.filter((l) => l.type === "headline");
    if (headlines.length > 1) {
      issues.push({
        severity: "critical",
        code: "multiple_headlines",
        message: `Scene ${scene.id} has multiple headlines — use one main message.`,
        sceneId: scene.id,
      });
    }

    for (const layer of scene.layers) {
      if (layer.lockToSafeZone && !rectInsideSafeZone(layer.bounds)) {
        issues.push({
          severity: "critical",
          code: "safe_zone",
          message: `Layer ${layer.id} exits social safe zone.`,
          sceneId: scene.id,
          layerId: layer.id,
        });
      }

      if (layer.assetId) {
        const asset = assets.get(layer.assetId);
        if (!asset) {
          issues.push({
            severity: "critical",
            code: "missing_asset",
            message: `Unknown asset ${layer.assetId}`,
            sceneId: scene.id,
            layerId: layer.id,
          });
        } else if (
          layer.type === "background" &&
          asset.kind === FINISHED_AD
        ) {
          issues.push({
            severity: "critical",
            code: "finished_ad_background",
            message: `Background must not use finished advertisement asset ${asset.id}.`,
            sceneId: scene.id,
            layerId: layer.id,
          });
        }
      }

      if (
        (layer.type === "headline" ||
          layer.type === "supporting" ||
          layer.type === "cta") &&
        layer.text
      ) {
        const boxW = layer.bounds.w * W;
        const boxH = layer.bounds.h * H;
        const fit = fitTextBlock({
          text: layer.text,
          boxWidthPx: boxW,
          boxHeightPx: boxH,
          maxFontPx: layer.maxFontPx,
          minFontPx: layer.minFontPx,
          maxLines: layer.maxLines,
        });
        if (!fit.fits) {
          issues.push({
            severity: "critical",
            code: "text_overflow",
            message: `Text does not fit in layer ${layer.id}: "${layer.text}"`,
            sceneId: scene.id,
            layerId: layer.id,
          });
        }

        // Entrance animation `end` is not exit — headlines stay until scene end
        // unless an explicit fade_out profile is used.
        const displayStart = layer.animation.start;
        const displayEnd =
          layer.animation.profile === "fade_out"
            ? (layer.animation.end ?? scene.durationSeconds)
            : scene.durationSeconds;
        if (layer.type === "headline" && displayEnd - displayStart < 1.4) {
          issues.push({
            severity: "critical",
            code: "headline_duration",
            message: `Headline ${layer.id} visible less than 1.4s.`,
            sceneId: scene.id,
            layerId: layer.id,
          });
        }
      }

      // Reject technical/internal labels in customer copy.
      const banned = [
        /authentic product showcase/i,
        /lifestyle marketing reel/i,
        /photography-led/i,
        /product showcase/i,
      ];
      if (
        layer.text &&
        banned.some((re) => re.test(layer.text as string))
      ) {
        issues.push({
          severity: "critical",
          code: "technical_copy",
          message: `Customer-facing copy looks like an internal label: "${layer.text}"`,
          sceneId: scene.id,
          layerId: layer.id,
        });
      }
    }

    // Avoid redundant brand wordmark under logo in same scene.
    const hasLogo = scene.layers.some((l) => l.type === "logo");
    for (const layer of scene.layers) {
      if (
        hasLogo &&
        layer.type === "supporting" &&
        layer.text &&
        /^tropical\s*battery$/i.test(layer.text.trim())
      ) {
        issues.push({
          severity: "critical",
          code: "duplicate_branding",
          message: `Redundant brand name under logo in scene ${scene.id}.`,
          sceneId: scene.id,
          layerId: layer.id,
        });
      }
    }
  }

  if (Math.abs(totalDur - board.durationTargetSeconds) > 2.5) {
    issues.push({
      severity: "warning",
      code: "duration_mismatch",
      message: `Scene sum ${totalDur.toFixed(1)}s vs target ${board.durationTargetSeconds}s.`,
    });
  }

  const critical = issues.filter((i) => i.severity === "critical");
  return { ok: critical.length === 0, issues };
}
