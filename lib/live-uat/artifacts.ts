import { mkdirSync, writeFileSync, readFileSync, existsSync, readdirSync } from "fs";
import { resolve } from "path";

import { getActiveLiveUatProfile } from "@/lib/live-uat/constants";

function rawDir() {
  return resolve(process.cwd(), getActiveLiveUatProfile().dir, "raw");
}

function ensureDir() {
  mkdirSync(rawDir(), { recursive: true });
}

export function saveLiveUatRawArtifact(params: {
  stage: "trend_research" | "ideation" | "caption" | "visual_prompt";
  payload: unknown;
  meta?: Record<string, unknown>;
}): string {
  ensureDir();
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const path = resolve(rawDir(), `${stamp}-${params.stage}.json`);
  writeFileSync(
    path,
    JSON.stringify(
      {
        savedAt: new Date().toISOString(),
        stage: params.stage,
        profile: getActiveLiveUatProfile().id,
        meta: params.meta ?? {},
        payload: params.payload,
      },
      null,
      2
    )
  );
  return path;
}

export function readLatestLiveUatRawArtifact(
  stage: "trend_research" | "ideation"
): { path: string; payload: unknown; meta?: Record<string, unknown> } | null {
  const dir = rawDir();
  if (!existsSync(dir)) return null;
  const files = readdirSync(dir)
    .filter((f) => f.endsWith(`-${stage}.json`))
    .sort();
  const latest = files[files.length - 1];
  if (!latest) return null;
  const path = resolve(dir, latest);
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as {
      payload: unknown;
      meta?: Record<string, unknown>;
    };
    return { path, payload: parsed.payload, meta: parsed.meta };
  } catch {
    return null;
  }
}
