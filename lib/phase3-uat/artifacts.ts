import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "fs";
import { resolve } from "path";

const PHASE3_DIR = "reports/phase3-controlled-uat";

function rawDir(): string {
  return resolve(process.cwd(), PHASE3_DIR, "raw");
}

function ensureDir(): void {
  mkdirSync(rawDir(), { recursive: true });
}

export function savePhase3RawArtifact(params: {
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
        profile: "validation",
        meta: params.meta ?? {},
        payload: params.payload,
      },
      null,
      2
    )
  );
  return path;
}

export function readLatestPhase3RawArtifact(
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
