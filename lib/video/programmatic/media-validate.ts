import { execFileSync } from "child_process";
import fs from "fs";

export type MediaValidationResult = {
  ok: boolean;
  issues: string[];
  width: number | null;
  height: number | null;
  fps: number | null;
  durationSeconds: number | null;
  codec: string | null;
  bytes: number;
};

function resolveFfmpeg(): string {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const ffmpegStatic = require("ffmpeg-static") as string | null;
  if (ffmpegStatic && fs.existsSync(ffmpegStatic)) return ffmpegStatic;
  throw new Error("ffmpeg-static binary not found");
}

/**
 * Validate an encoded MP4 using ffmpeg -i stderr parse (no ffprobe dependency).
 */
export function validateEncodedMp4(params: {
  filePath: string;
  expectWidth?: number;
  expectHeight?: number;
  expectFps?: number;
  expectDurationSeconds?: number;
  durationToleranceSeconds?: number;
}): MediaValidationResult {
  const issues: string[] = [];
  if (!fs.existsSync(params.filePath)) {
    return {
      ok: false,
      issues: ["MP4 file missing"],
      width: null,
      height: null,
      fps: null,
      durationSeconds: null,
      codec: null,
      bytes: 0,
    };
  }

  const bytes = fs.statSync(params.filePath).size;
  if (bytes < 20_000) issues.push(`MP4 suspiciously small (${bytes} bytes)`);

  let stderr = "";
  try {
    execFileSync(resolveFfmpeg(), ["-i", params.filePath], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch (err) {
    // ffmpeg -i exits non-zero; stderr holds stream info.
    const e = err as { stderr?: Buffer | string };
    stderr = typeof e.stderr === "string" ? e.stderr : e.stderr?.toString("utf8") ?? "";
  }

  const durationMatch = stderr.match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/);
  const streamMatch = stderr.match(
    /Video:\s*([^\s,]+).*?,\s*(\d+)x(\d+).*?,\s*([\d.]+)\s*fps/i
  );

  const durationSeconds = durationMatch
    ? Number(durationMatch[1]) * 3600 +
      Number(durationMatch[2]) * 60 +
      Number(durationMatch[3])
    : null;
  const codec = streamMatch?.[1] ?? null;
  const width = streamMatch ? Number(streamMatch[2]) : null;
  const height = streamMatch ? Number(streamMatch[3]) : null;
  const fps = streamMatch ? Number(streamMatch[4]) : null;

  if (!codec || !/h264|avc/i.test(codec)) {
    issues.push(`Unexpected codec: ${codec ?? "unknown"}`);
  }
  if (params.expectWidth && width !== params.expectWidth) {
    issues.push(`Width ${width} ≠ ${params.expectWidth}`);
  }
  if (params.expectHeight && height !== params.expectHeight) {
    issues.push(`Height ${height} ≠ ${params.expectHeight}`);
  }
  if (params.expectFps && fps != null && Math.abs(fps - params.expectFps) > 1.5) {
    issues.push(`FPS ${fps} ≠ ${params.expectFps}`);
  }
  if (
    params.expectDurationSeconds != null &&
    durationSeconds != null &&
    Math.abs(durationSeconds - params.expectDurationSeconds) >
      (params.durationToleranceSeconds ?? 1.5)
  ) {
    issues.push(
      `Duration ${durationSeconds.toFixed(2)}s ≠ ~${params.expectDurationSeconds}s`
    );
  }

  return {
    ok: issues.length === 0,
    issues,
    width,
    height,
    fps,
    durationSeconds,
    codec,
    bytes,
  };
}

export function validateThumbnailJpeg(filePath: string): {
  ok: boolean;
  issues: string[];
  bytes: number;
} {
  if (!fs.existsSync(filePath)) {
    return { ok: false, issues: ["Thumbnail missing"], bytes: 0 };
  }
  const bytes = fs.statSync(filePath).size;
  const issues: string[] = [];
  if (bytes < 2_000) issues.push("Thumbnail too small");
  const buf = fs.readFileSync(filePath);
  if (buf[0] !== 0xff || buf[1] !== 0xd8) {
    issues.push("Thumbnail is not a JPEG");
  }
  return { ok: issues.length === 0, issues, bytes };
}
