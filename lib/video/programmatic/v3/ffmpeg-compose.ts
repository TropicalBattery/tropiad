import { execFileSync } from "child_process";
import fs from "fs";
import path from "path";

import type { PreparedLayer, PreparedScene } from "@/lib/video/programmatic/v3/prepare-layers";

const DEFAULT_FFMPEG_TIMEOUT_MS = 300_000;

function resolveFfmpeg(): string {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const ffmpegStatic = require("ffmpeg-static") as string | null;
  if (ffmpegStatic && fs.existsSync(ffmpegStatic)) return ffmpegStatic;
  throw new Error("ffmpeg-static binary not found");
}

export function runFfmpeg(
  args: string[],
  options?: { timeoutMs?: number }
): void {
  execFileSync(resolveFfmpeg(), args, {
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 32 * 1024 * 1024,
    timeout: options?.timeoutMs ?? DEFAULT_FFMPEG_TIMEOUT_MS,
    killSignal: "SIGTERM",
  });
}

export function getFfmpegBinaryInfo(): {
  path: string;
  bytes: number;
  mb: number;
  licensePath: string | null;
  licenseExcerpt: string | null;
} {
  const bin = resolveFfmpeg();
  const stat = fs.statSync(bin);
  const candidates = [
    path.join(path.dirname(bin), "ffmpeg.exe.LICENSE"),
    path.join(path.dirname(bin), "LICENSE"),
    path.join(process.cwd(), "node_modules", "ffmpeg-static", "LICENSE"),
  ];
  const licensePath = candidates.find((p) => fs.existsSync(p)) ?? null;
  return {
    path: bin,
    bytes: stat.size,
    mb: Number((stat.size / (1024 * 1024)).toFixed(2)),
    licensePath,
    licenseExcerpt: licensePath
      ? fs.readFileSync(licensePath, "utf8").slice(0, 500)
      : null,
  };
}

function escapePath(p: string): string {
  return p.replace(/\\/g, "/");
}

/**
 * Build one scene MP4 using FFmpeg overlays for motion.
 * Background pan via crop on overscale still; other layers fade/slide via fade+overlay.
 */
export function encodePreparedScene(params: {
  prepared: PreparedScene;
  width: number;
  height: number;
  fps: number;
  outputPath: string;
  workDir: string;
}): { durationSeconds: number } {
  const { prepared, width, height, fps, outputPath, workDir } = params;
  const dur = prepared.scene.durationSeconds;
  const bgOver = prepared.backgroundOverscalePath;
  const overlays = prepared.layers.filter((l) => l.type !== "background");

  const inputs: string[] = [];
  const args: string[] = ["-y"];

  // Input 0: background (overscale preferred)
  if (bgOver) {
    args.push("-loop", "1", "-t", String(dur), "-i", bgOver);
  } else {
    const bg = prepared.layers.find((l) => l.type === "background");
    if (!bg) throw new Error(`Scene ${prepared.scene.id} missing background`);
    args.push("-loop", "1", "-t", String(dur), "-i", bg.path);
  }

  for (const layer of overlays) {
    args.push("-loop", "1", "-t", String(dur), "-i", layer.path);
  }

  const filters: string[] = [];
  const bgLayer = prepared.layers.find((l) => l.type === "background");
  const profile = bgLayer?.layer.animation.profile;
  const wantsPan =
    profile === "photo_pan" || profile === "background_parallax";
  const frames = Math.max(2, Math.round(dur * fps));

  if (bgOver && wantsPan) {
    const panX = bgLayer?.layer.animation.panX ?? 0;
    const panY = bgLayer?.layer.animation.panY ?? 0;
    // Mild Ken Burns; pan bias from storyboard panX/panY (no per-frame Sharp).
    const xExpr =
      panX === 0
        ? "iw/2-(iw/zoom/2)"
        : `(iw/2-(iw/zoom/2))+((${panX.toFixed(3)})*iw)*(on/${frames})`;
    const yExpr =
      panY === 0
        ? "ih/2-(ih/zoom/2)"
        : `(ih/2-(ih/zoom/2))+((${panY.toFixed(3)})*ih)*(on/${frames})`;
    filters.push(
      `[0:v]scale=1600:-1,zoompan=z='min(zoom+0.00055,1.06)':x='${xExpr}':y='${yExpr}':d=${frames}:s=${width}x${height}:fps=${fps},setsar=1[base]`
    );
  } else {
    filters.push(
      `[0:v]scale=${width}:${height}:force_original_aspect_ratio=decrease,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=${fps}[base]`
    );
  }

  let current = "base";
  overlays.forEach((layer, idx) => {
    const inputIdx = idx + 1;
    const anim = layer.layer.animation;
    const start = anim.start ?? 0;
    // Opacity entrance stays short so opening frames are not empty; scale/slide may run longer.
    const fadeDur = Math.min(
      0.45,
      Math.max(
        0.18,
        Math.min(0.45, (anim.end ?? start + 0.4) - start)
      )
    );
    const labelFaded = `ovf${idx}`;
    const labelScaled = `ovs${idx}`;
    const labelOut = `v${idx}`;
    const profile = anim.profile;

    // Alpha fade in; text/CTA also fade out before scene end to avoid dual headlines in xfade.
    const isTextish =
      layer.type === "headline" ||
      layer.type === "supporting" ||
      layer.type === "cta";
    const fadeOutStart = Math.max(start + fadeDur + 0.35, dur - 0.55);
    const fadeOutDur = Math.min(0.45, Math.max(0.2, dur - fadeOutStart));
    if (isTextish && fadeOutStart < dur - 0.05) {
      filters.push(
        `[${inputIdx}:v]format=rgba,fade=t=in:st=${start.toFixed(2)}:d=${fadeDur.toFixed(2)}:alpha=1,fade=t=out:st=${fadeOutStart.toFixed(2)}:d=${fadeOutDur.toFixed(2)}:alpha=1[${labelFaded}]`
      );
    } else {
      filters.push(
        `[${inputIdx}:v]format=rgba,fade=t=in:st=${start.toFixed(2)}:d=${fadeDur.toFixed(2)}:alpha=1[${labelFaded}]`
      );
    }

    let overlaySrc = labelFaded;
    if (
      profile === "gentle_scale" ||
      profile === "product_reveal" ||
      (anim.fromScale != null && anim.toScale != null)
    ) {
      const from = anim.fromScale ?? (profile === "product_reveal" ? 0.92 : 1);
      const to = anim.toScale ?? 1.03;
      const startF = Math.round(start * fps);
      const endF = Math.max(
        startF + 1,
        Math.round((anim.end ?? start + fadeDur) * fps)
      );
      // Ease scale from `from` → `to` over entrance, then hold.
      const scaleExpr = `if(lt(n\\,${startF})\\,${from.toFixed(3)}\\,if(lt(n\\,${endF})\\,${from.toFixed(3)}+(${(to - from).toFixed(3)})*(n-${startF})/(${endF - startF})\\,${to.toFixed(3)}))`;
      filters.push(
        `[${labelFaded}]scale=w='iw*(${scaleExpr})':h='ih*(${scaleExpr})':eval=frame[${labelScaled}]`
      );
      overlaySrc = labelScaled;
    }

    const { x, y } = restingOverlayPosition(layer, width, height);
    // Controlled entrance offsets (slide / reveal) eased via FFmpeg overlay expressions.
    let xExpr = String(x);
    let yExpr = String(y);
    const endSec = anim.end ?? start + fadeDur;
    if (profile === "slide_in_left") {
      xExpr = `if(lt(t\\,${start})\\,${x - 48}\\,if(lt(t\\,${endSec.toFixed(2)})\\,${x - 48}+48*(t-${start})/(${(endSec - start).toFixed(2)})\\,${x}))`;
    } else if (profile === "slide_in_right") {
      xExpr = `if(lt(t\\,${start})\\,${x + 48}\\,if(lt(t\\,${endSec.toFixed(2)})\\,${x + 48}-48*(t-${start})/(${(endSec - start).toFixed(2)})\\,${x}))`;
    } else if (
      profile === "slide_in_up" ||
      profile === "product_reveal" ||
      profile === "text_reveal"
    ) {
      yExpr = `if(lt(t\\,${start})\\,${y + 36}\\,if(lt(t\\,${endSec.toFixed(2)})\\,${y + 36}-36*(t-${start})/(${(endSec - start).toFixed(2)})\\,${y}))`;
    }

    filters.push(
      `[${current}][${overlaySrc}]overlay=x='${xExpr}':y='${yExpr}':format=auto[${labelOut}]`
    );
    current = labelOut;
    void inputs;
  });

  const filterPath = path.join(workDir, "filter.txt");
  // Use filter_complex_script for Windows path safety with many overlays.
  const script = `${filters.join(";\n")}`;
  fs.writeFileSync(filterPath, script);

  args.push(
    "-filter_complex_script",
    filterPath,
    "-map",
    `[${current}]`,
    "-t",
    String(dur),
    "-c:v",
    "libx264",
    "-pix_fmt",
    "yuv420p",
    "-preset",
    "veryfast",
    "-crf",
    "20",
    "-r",
    String(fps),
    "-movflags",
    "+faststart",
    "-an",
    outputPath
  );

  runFfmpeg(args);
  return { durationSeconds: dur };
}

function restingOverlayPosition(
  layer: PreparedLayer,
  canvasW: number,
  canvasH: number
): { x: number; y: number } {
  const profile = layer.layer.animation.profile;
  let x = layer.x;
  let y = layer.y;
  // Settled position after entrance — keep fully on-canvas.
  if (profile === "slide_in_left") x = Math.max(0, x);
  if (profile === "slide_in_right") x = Math.min(canvasW - layer.width, x);
  if (
    profile === "slide_in_up" ||
    profile === "product_reveal" ||
    profile === "text_reveal"
  ) {
    y = Math.max(0, Math.min(canvasH - layer.height, y));
  }
  return {
    x: Math.max(0, Math.min(canvasW - 1, x)),
    y: Math.max(0, Math.min(canvasH - 1, y)),
  };
}

export function concatScenesWithFade(params: {
  clips: string[];
  sceneDurations: number[];
  fadeSeconds: number;
  fps: number;
  outputPath: string;
  workDir: string;
}): { encodedDurationSeconds: number } {
  const { clips, sceneDurations, fadeSeconds, fps, outputPath, workDir } = params;
  if (clips.length === 1) {
    fs.copyFileSync(clips[0], outputPath);
    return { encodedDurationSeconds: sceneDurations[0] };
  }

  const fade = Math.min(fadeSeconds, ...sceneDurations.map((d) => d / 3));
  const args: string[] = ["-y"];
  for (const clip of clips) {
    args.push("-i", clip);
  }

  let filter = "";
  let last = "[0:v]";
  let offset = sceneDurations[0] - fade;
  for (let i = 1; i < clips.length; i += 1) {
    const out = i === clips.length - 1 ? "[vout]" : `[vx${i}]`;
    filter += `${last}[${i}:v]xfade=transition=fade:duration=${fade.toFixed(3)}:offset=${offset.toFixed(3)}${out};`;
    last = out;
    offset += sceneDurations[i] - fade;
  }

  const scriptPath = path.join(workDir, "xfade.txt");
  fs.writeFileSync(scriptPath, filter.replace(/;$/, ""));
  args.push(
    "-filter_complex_script",
    scriptPath,
    "-map",
    "[vout]",
    "-c:v",
    "libx264",
    "-pix_fmt",
    "yuv420p",
    "-preset",
    "veryfast",
    "-crf",
    "20",
    "-r",
    String(fps),
    "-movflags",
    "+faststart",
    "-an",
    outputPath
  );
  runFfmpeg(args);

  const encodedDurationSeconds =
    sceneDurations.reduce((a, b) => a + b, 0) - fade * (clips.length - 1);
  return { encodedDurationSeconds };
}

export function extractFrameJpeg(params: {
  videoPath: string;
  atSeconds: number;
  outputPath: string;
}): void {
  runFfmpeg([
    "-y",
    "-ss",
    String(Math.max(0, params.atSeconds)),
    "-i",
    params.videoPath,
    "-frames:v",
    "1",
    "-q:v",
    "2",
    params.outputPath,
  ]);
}

void escapePath;
