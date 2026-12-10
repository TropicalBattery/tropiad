import fs from "fs";
import path from "path";
import { performance } from "perf_hooks";

import { buildContactSheet } from "@/lib/video/programmatic/v2/contact-sheet";
import type { StoryboardV2, ValidationReport } from "@/lib/video/programmatic/v2/types";
import {
  concatScenesWithFade,
  extractFrameJpeg,
  getFfmpegBinaryInfo,
  runFfmpeg,
  encodePreparedScene,
} from "@/lib/video/programmatic/v3/ffmpeg-compose";
import { prepareSceneLayers } from "@/lib/video/programmatic/v3/prepare-layers";
import { validateStoryboardV3 } from "@/lib/video/programmatic/v3/validate";

export type RenderV3Metrics = {
  id: string;
  assetPrepMs: number;
  encodeMs: number;
  totalMs: number;
  fps: number;
  outputBytes: number;
  nodeRssMb: number;
  ffmpegPeakRssMb: number | null;
  tempBytesApprox: number;
  storyboardDurationSeconds: number;
  encodedDurationSeconds: number;
  resolution: string;
};

export type RenderV3Result = {
  ok: boolean;
  validation: ValidationReport;
  outputMp4?: string;
  thumbPath?: string;
  contactSheetPath?: string;
  metrics?: RenderV3Metrics;
  rejectedReason?: string;
  subjectiveNote: string;
};

function dirSize(dir: string): number {
  if (!fs.existsSync(dir)) return 0;
  let total = 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    total += entry.isDirectory() ? dirSize(p) : fs.statSync(p).size;
  }
  return total;
}

function watchFfmpegRss(peak: { mb: number | null }, ms: number): () => void {
  if (process.platform !== "win32") return () => undefined;
  // Dynamic import avoided: sync polling helper only used on Windows local benchmarks.
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { execFileSync } = require("child_process") as typeof import("child_process");
  const timer = setInterval(() => {
    try {
      const out = execFileSync(
        "powershell",
        [
          "-NoProfile",
          "-Command",
          "(Get-Process ffmpeg -ErrorAction SilentlyContinue | Measure-Object WorkingSet64 -Maximum).Maximum",
        ],
        { encoding: "utf8" }
      ).trim();
      const bytes = Number(out);
      if (Number.isFinite(bytes) && bytes > 0) {
        const mb = bytes / (1024 * 1024);
        peak.mb = peak.mb == null ? mb : Math.max(peak.mb, mb);
      }
    } catch {
      // ignore
    }
  }, ms);
  return () => clearInterval(timer);
}

/**
 * V3 render: Sharp prepares reusable plates once; FFmpeg applies motion at 30fps.
 */
export async function renderStoryboardV3(params: {
  board: StoryboardV2;
  root?: string;
  outDir: string;
  fps?: number;
}): Promise<RenderV3Result> {
  const root = params.root ?? process.cwd();
  const fps = params.fps ?? 30;
  const board = params.board;
  const subjectiveNote =
    "Automated validation passed does not imply subjective advertising quality ≥ 8/10.";

  const preValidation = validateStoryboardV3(board, { targetFps: fps });
  if (!preValidation.ok) {
    return {
      ok: false,
      validation: preValidation,
      rejectedReason: preValidation.issues
        .filter((i) => i.severity === "critical")
        .map((i) => i.message)
        .join("; "),
      subjectiveNote,
    };
  }

  const outDir = params.outDir;
  const workDir = path.join(outDir, "_work", board.id);
  fs.mkdirSync(workDir, { recursive: true });
  fs.mkdirSync(outDir, { recursive: true });

  const wallStart = performance.now();
  let assetPrepMs = 0;
  let sceneEncodeMs = 0;
  const sceneClips: string[] = [];
  const sceneDurations: number[] = [];

  for (let s = 0; s < board.scenes.length; s += 1) {
    const scene = board.scenes[s];
    const sceneDir = path.join(workDir, `scene-${s}`);
    const prepStart = performance.now();
    const prepared = await prepareSceneLayers({
      board,
      scene,
      root,
      workDir: sceneDir,
    });
    assetPrepMs += performance.now() - prepStart;

    const clipPath = path.join(workDir, `scene-${s}.mp4`);
    const sceneEncodeStart = performance.now();
    encodePreparedScene({
      prepared,
      width: board.width,
      height: board.height,
      fps,
      outputPath: clipPath,
      workDir: sceneDir,
    });
    sceneEncodeMs += performance.now() - sceneEncodeStart;
    sceneClips.push(clipPath);
    sceneDurations.push(scene.durationSeconds);
  }

  const encodeStart = performance.now();
  const peak = { mb: null as number | null };
  const stopWatch = watchFfmpegRss(peak, 300);
  const outputMp4 = path.join(outDir, `${board.id}.mp4`);
  let encodedDurationSeconds = 0;
  try {
    const joined = concatScenesWithFade({
      clips: sceneClips,
      sceneDurations,
      fadeSeconds: 0.4,
      fps,
      outputPath: outputMp4,
      workDir,
    });
    encodedDurationSeconds = joined.encodedDurationSeconds;
  } finally {
    stopWatch();
  }
  const encodeMs = sceneEncodeMs + (performance.now() - encodeStart);
  const totalMs = performance.now() - wallStart;

  const postValidation = validateStoryboardV3(board, {
    encodedDurationSeconds,
    encodedFps: fps,
    targetFps: fps,
  });

  // Sample frames via FFmpeg (cheap vs Sharp per-frame).
  // Timestamps use encoded timeline (xfade overlaps), avoiding mid-transition samples.
  const samplePaths: string[] = [];
  const sampleLabels: string[] = [];
  let tCursor = 0;
  const fade = 0.4;
  for (let s = 0; s < board.scenes.length; s += 1) {
    const scene = board.scenes[s];
    const sceneSpan =
      scene.durationSeconds - (s < board.scenes.length - 1 ? fade : 0);
    const openAt = tCursor + Math.min(0.35, sceneSpan * 0.12);
    const midAt = tCursor + sceneSpan * 0.5;
    const endAt = tCursor + Math.max(openAt + 0.2, sceneSpan - 0.25);
    const points = [
      { label: `${scene.id}:open`, at: openAt },
      { label: `${scene.id}:mid`, at: midAt },
      { label: `${scene.id}:end`, at: endAt },
    ];
    for (const point of points) {
      const framePath = path.join(workDir, `sample-${samplePaths.length}.jpg`);
      try {
        extractFrameJpeg({
          videoPath: outputMp4,
          atSeconds: Math.min(
            Math.max(0, point.at),
            Math.max(0, encodedDurationSeconds - 0.05)
          ),
          outputPath: framePath,
        });
        samplePaths.push(framePath);
        sampleLabels.push(point.label);
      } catch {
        // ignore sample failures
      }
    }
    tCursor += sceneSpan;
  }

  const frames = samplePaths
    .filter((p) => fs.existsSync(p))
    .map((p) => fs.readFileSync(p));
  const contactSheetPath = path.join(outDir, `${board.id}-contact.jpg`);
  if (frames.length) {
    const sheet = await buildContactSheet({
      frames,
      labels: sampleLabels.slice(0, frames.length),
      columns: Math.min(4, frames.length),
    });
    fs.writeFileSync(contactSheetPath, sheet);
  }

  const thumbPath = path.join(outDir, `${board.id}-thumb.jpg`);
  const thumbSrc =
    samplePaths[Math.min(1, samplePaths.length - 1)] ?? samplePaths[0];
  if (thumbSrc && fs.existsSync(thumbSrc)) {
    fs.copyFileSync(thumbSrc, thumbPath);
  }

  const outputBytes = fs.statSync(outputMp4).size;
  if (outputBytes < 20_000) {
    return {
      ok: false,
      validation: postValidation,
      rejectedReason: "Encoded MP4 is suspiciously small.",
      outputMp4,
      thumbPath,
      contactSheetPath,
      subjectiveNote,
    };
  }

  // Opening-frame sample check: first extracted frame should exist.
  if (!samplePaths[0] || !fs.existsSync(samplePaths[0])) {
    postValidation.issues.push({
      severity: "warning",
      code: "opening_frame_sample_missing",
      message: "Could not extract opening frame sample for review.",
    });
  }

  const critical = postValidation.issues.filter((i) => i.severity === "critical");
  return {
    ok: critical.length === 0,
    validation: postValidation,
    rejectedReason:
      critical.length > 0
        ? critical.map((i) => i.message).join("; ")
        : undefined,
    outputMp4,
    thumbPath: fs.existsSync(thumbPath) ? thumbPath : undefined,
    contactSheetPath: fs.existsSync(contactSheetPath)
      ? contactSheetPath
      : undefined,
    metrics: {
      id: board.id,
      assetPrepMs: Math.round(assetPrepMs),
      encodeMs: Math.round(encodeMs),
      totalMs: Math.round(totalMs),
      fps,
      outputBytes,
      nodeRssMb: Math.round(process.memoryUsage().rss / (1024 * 1024)),
      ffmpegPeakRssMb: peak.mb == null ? null : Number(peak.mb.toFixed(1)),
      tempBytesApprox: dirSize(workDir),
      storyboardDurationSeconds: board.scenes.reduce(
        (a, s) => a + s.durationSeconds,
        0
      ),
      encodedDurationSeconds: Number(encodedDurationSeconds.toFixed(2)),
      resolution: `${board.width}x${board.height}`,
    },
    subjectiveNote,
  };
}

export { getFfmpegBinaryInfo, runFfmpeg };
