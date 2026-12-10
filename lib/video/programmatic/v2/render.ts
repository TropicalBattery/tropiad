import { execFileSync } from "child_process";
import fs from "fs";
import path from "path";
import { performance } from "perf_hooks";

import { composeSceneFrame } from "@/lib/video/programmatic/v2/compose-frame";
import { buildContactSheet } from "@/lib/video/programmatic/v2/contact-sheet";
import { validateStoryboard } from "@/lib/video/programmatic/v2/validate";
import type {
  StoryboardV2,
  ValidationReport,
} from "@/lib/video/programmatic/v2/types";

export type RenderV2Metrics = {
  id: string;
  scenePrepMs: number;
  encodeMs: number;
  totalMs: number;
  frameCount: number;
  outputBytes: number;
  nodeRssMb: number;
  ffmpegPeakRssMb: number | null;
  tempBytesApprox: number;
  fps: number;
  durationSeconds: number;
};

export type RenderV2Result = {
  ok: boolean;
  validation: ValidationReport;
  outputMp4?: string;
  thumbPath?: string;
  contactSheetPath?: string;
  metrics?: RenderV2Metrics;
  rejectedReason?: string;
};

function resolveFfmpeg(): string {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const ffmpegStatic = require("ffmpeg-static") as string | null;
    if (ffmpegStatic && fs.existsSync(ffmpegStatic)) return ffmpegStatic;
  } catch {
    // fall through
  }
  throw new Error("ffmpeg-static binary not found");
}

function ensureDir(dir: string) {
  fs.mkdirSync(dir, { recursive: true });
}

function dirSizeBytes(dir: string): number {
  if (!fs.existsSync(dir)) return 0;
  let total = 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) total += dirSizeBytes(p);
    else total += fs.statSync(p).size;
  }
  return total;
}

async function watchFfmpegRss(
  peak: { mb: number | null },
  ms: number
): Promise<() => void> {
  if (process.platform !== "win32") {
    return () => undefined;
  }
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

function runFfmpeg(args: string[]): void {
  execFileSync(resolveFfmpeg(), args, {
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 20 * 1024 * 1024,
  });
}

/**
 * Render a V2 storyboard to MP4 with validation, thumbnails, and contact sheet.
 * Rejects when critical composition checks fail — encoding success alone is not enough.
 */
export async function renderStoryboardV2(params: {
  board: StoryboardV2;
  root?: string;
  outDir: string;
  fps?: number;
}): Promise<RenderV2Result> {
  const root = params.root ?? process.cwd();
  const fps = params.fps ?? 12;
  const board = params.board;
  const validation = validateStoryboard(board);

  if (!validation.ok) {
    return {
      ok: false,
      validation,
      rejectedReason: validation.issues
        .filter((i) => i.severity === "critical")
        .map((i) => i.message)
        .join("; "),
    };
  }

  const outDir = params.outDir;
  const workDir = path.join(outDir, "_work", board.id);
  ensureDir(workDir);
  ensureDir(outDir);

  const wallStart = performance.now();
  let scenePrepMs = 0;
  let frameCount = 0;
  const sampleFrames: { buf: Buffer; label: string }[] = [];
  const sceneClips: string[] = [];

  // Compose frames per scene, encode each scene, then concat with fades.
  for (let s = 0; s < board.scenes.length; s += 1) {
    const scene = board.scenes[s];
    const sceneDir = path.join(workDir, `scene-${s}`);
    ensureDir(sceneDir);

    const frames = Math.max(2, Math.round(scene.durationSeconds * fps));
    const prepStart = performance.now();

    for (let i = 0; i < frames; i += 1) {
      const t = (i / Math.max(1, frames - 1)) * scene.durationSeconds;
      const frame = await composeSceneFrame(board, scene, t, root);
      const framePath = path.join(
        sceneDir,
        `frame-${String(i).padStart(4, "0")}.jpg`
      );
      fs.writeFileSync(framePath, frame);
      frameCount += 1;

      const isOpen = s === 0 && i === 0;
      const isMid = i === Math.floor(frames / 2);
      const isEnd = i === frames - 1;
      if (isOpen || isMid || isEnd) {
        sampleFrames.push({
          buf: frame,
          label: `${scene.id}:${isOpen ? "open" : isMid ? "mid" : "end"}`,
        });
      }
    }
    scenePrepMs += performance.now() - prepStart;

    const clipPath = path.join(workDir, `scene-${s}.mp4`);
    runFfmpeg([
      "-y",
      "-framerate",
      String(fps),
      "-i",
      path.join(sceneDir, "frame-%04d.jpg"),
      "-c:v",
      "libx264",
      "-pix_fmt",
      "yuv420p",
      "-preset",
      "veryfast",
      "-crf",
      "22",
      "-movflags",
      "+faststart",
      clipPath,
    ]);
    sceneClips.push(clipPath);
  }

  const encodeStart = performance.now();
  const peak = { mb: null as number | null };
  const stopWatch = await watchFfmpegRss(peak, 400);

  const outputMp4 = path.join(outDir, `${board.id}.mp4`);
  try {
    if (sceneClips.length === 1) {
      fs.copyFileSync(sceneClips[0], outputMp4);
    } else {
      // Soft fades via xfade chain when durations allow; else concat demuxer.
      const listFile = path.join(workDir, "concat.txt");
      fs.writeFileSync(
        listFile,
        sceneClips.map((c) => `file '${c.replace(/\\/g, "/")}'`).join("\n")
      );

      // Prefer xfade for first→rest when short clips.
      try {
        const fade = 0.35;
        let filter = "";
        let last = "[0:v]";
        let offset = board.scenes[0].durationSeconds - fade;
        for (let i = 1; i < sceneClips.length; i += 1) {
          const out = i === sceneClips.length - 1 ? "[vout]" : `[v${i}]`;
          filter += `${last}[${i}:v]xfade=transition=fade:duration=${fade}:offset=${offset.toFixed(3)}${out};`;
          last = out;
          offset += board.scenes[i].durationSeconds - fade;
        }
        const inputs = sceneClips.flatMap((c) => ["-i", c]);
        runFfmpeg([
          "-y",
          ...inputs,
          "-filter_complex",
          filter.replace(/;$/, ""),
          "-map",
          "[vout]",
          "-c:v",
          "libx264",
          "-pix_fmt",
          "yuv420p",
          "-preset",
          "veryfast",
          "-crf",
          "22",
          "-movflags",
          "+faststart",
          "-an",
          outputMp4,
        ]);
      } catch {
        runFfmpeg([
          "-y",
          "-f",
          "concat",
          "-safe",
          "0",
          "-i",
          listFile,
          "-c:v",
          "libx264",
          "-pix_fmt",
          "yuv420p",
          "-preset",
          "veryfast",
          "-crf",
          "22",
          "-movflags",
          "+faststart",
          outputMp4,
        ]);
      }
    }
  } finally {
    stopWatch();
  }

  const encodeMs = performance.now() - encodeStart;
  const totalMs = performance.now() - wallStart;

  // Thumbnail = middle sample of first content scene (skip pure open if possible).
  const thumbBuf =
    sampleFrames[Math.min(1, sampleFrames.length - 1)]?.buf ??
    sampleFrames[0]?.buf;
  const thumbPath = path.join(outDir, `${board.id}-thumb.jpg`);
  if (thumbBuf) fs.writeFileSync(thumbPath, thumbBuf);

  const sheet = await buildContactSheet({
    frames: sampleFrames.map((s) => s.buf),
    labels: sampleFrames.map((s) => s.label),
    columns: Math.min(4, sampleFrames.length),
  });
  const contactSheetPath = path.join(outDir, `${board.id}-contact.jpg`);
  fs.writeFileSync(contactSheetPath, sheet);

  const outputBytes = fs.statSync(outputMp4).size;
  const durationSeconds = board.scenes.reduce(
    (acc, sc) => acc + sc.durationSeconds,
    0
  );

  // Post-encode sanity: file must exist and be non-trivial.
  if (outputBytes < 20_000) {
    return {
      ok: false,
      validation,
      rejectedReason: "Encoded MP4 is suspiciously small.",
      outputMp4,
      thumbPath,
      contactSheetPath,
    };
  }

  return {
    ok: true,
    validation,
    outputMp4,
    thumbPath,
    contactSheetPath,
    metrics: {
      id: board.id,
      scenePrepMs: Math.round(scenePrepMs),
      encodeMs: Math.round(encodeMs),
      totalMs: Math.round(totalMs),
      frameCount,
      outputBytes,
      nodeRssMb: Math.round(process.memoryUsage().rss / (1024 * 1024)),
      ffmpegPeakRssMb: peak.mb == null ? null : Number(peak.mb.toFixed(1)),
      tempBytesApprox: dirSizeBytes(workDir),
      fps,
      durationSeconds,
    },
  };
}
