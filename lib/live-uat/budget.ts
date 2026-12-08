import {
  mkdirSync,
  readFileSync,
  writeFileSync,
  existsSync,
  openSync,
  closeSync,
  unlinkSync,
} from "fs";
import { resolve } from "path";

import { getActiveLiveUatProfile } from "@/lib/live-uat/constants";

export type LiveUatBudgetKey =
  | "trend_research"
  | "ideation"
  | "caption"
  | "visual_prompt"
  | "claude_retry"
  | "flux_schnell"
  | "cloudflare";

export type LiveUatBudgetState = Record<
  LiveUatBudgetKey,
  { max: number; used: number }
>;

function profilePaths() {
  const profile = getActiveLiveUatProfile();
  const dir = resolve(process.cwd(), profile.dir);
  return {
    profile,
    dir,
    counterPath: resolve(dir, "budget.json"),
    lockPath: resolve(dir, "budget.lock"),
  };
}

function emptyState(): LiveUatBudgetState {
  const max = getActiveLiveUatProfile().budgetMax;
  return {
    trend_research: { max: max.trend_research, used: 0 },
    ideation: { max: max.ideation, used: 0 },
    caption: { max: max.caption, used: 0 },
    visual_prompt: { max: max.visual_prompt, used: 0 },
    claude_retry: { max: max.claude_retry, used: 0 },
    flux_schnell: { max: max.flux_schnell, used: 0 },
    cloudflare: { max: max.cloudflare, used: 0 },
  };
}

function readStateUnlocked(): LiveUatBudgetState {
  const { counterPath, profile } = profilePaths();
  const base = emptyState();
  try {
    if (!existsSync(counterPath)) return base;
    const raw = JSON.parse(readFileSync(counterPath, "utf8")) as Partial<
      LiveUatBudgetState
    > & { updatedAt?: string; note?: string; usdCeiling?: number };
    for (const key of Object.keys(base) as LiveUatBudgetKey[]) {
      const row = raw[key];
      if (row && typeof row.used === "number") {
        base[key].used = Math.max(0, row.used);
      }
      base[key].max = profile.budgetMax[key];
    }
    return base;
  } catch {
    return base;
  }
}

function writeStateUnlocked(state: LiveUatBudgetState): void {
  const { dir, counterPath, profile } = profilePaths();
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    counterPath,
    JSON.stringify(
      {
        ...state,
        updatedAt: new Date().toISOString(),
        note: `Do not reset during an active Live UAT session (${profile.id}).`,
        usdCeiling: profile.usdCeiling,
        profile: profile.id,
      },
      null,
      2
    )
  );
}

function withBudgetLock<T>(fn: () => T): T {
  const { dir, lockPath } = profilePaths();
  mkdirSync(dir, { recursive: true });
  const started = Date.now();
  for (;;) {
    try {
      const fd = openSync(lockPath, "wx");
      closeSync(fd);
      break;
    } catch (error) {
      const code =
        error && typeof error === "object" && "code" in error
          ? String((error as { code?: string }).code)
          : "";
      if (code !== "EEXIST") throw error;
      if (Date.now() - started > 5000) {
        throw new Error("Live UAT budget lock timeout — retry shortly.");
      }
      const waitUntil = Date.now() + 25;
      while (Date.now() < waitUntil) {
        // no-op
      }
    }
  }
  try {
    return fn();
  } finally {
    try {
      unlinkSync(lockPath);
    } catch {
      // ignore
    }
  }
}

export function getLiveUatBudgetState(): LiveUatBudgetState {
  return withBudgetLock(() => readStateUnlocked());
}

export function assertLiveUatBudget(key: LiveUatBudgetKey, label?: string): void {
  withBudgetLock(() => {
    const state = readStateUnlocked();
    const row = state[key];
    if (row.used >= row.max) {
      throw new Error(
        `${label ?? key} blocked: Live UAT budget exhausted (${row.used}/${row.max}).`
      );
    }
  });
}

export function consumeLiveUatBudget(
  key: LiveUatBudgetKey,
  label?: string
): LiveUatBudgetState {
  return withBudgetLock(() => {
    const state = readStateUnlocked();
    const row = state[key];
    if (row.used >= row.max) {
      throw new Error(
        `${label ?? key} blocked: Live UAT budget exhausted (${row.used}/${row.max}).`
      );
    }
    state[key].used += 1;
    writeStateUnlocked(state);
    return state;
  });
}

export function ensureLiveUatBudgetFile(): LiveUatBudgetState {
  return withBudgetLock(() => {
    const state = readStateUnlocked();
    writeStateUnlocked(state);
    return state;
  });
}

/** Fresh counters only before a brand-new authorized session begins. */
export function initializeLiveUatBudgetForAuthorizedSession(): LiveUatBudgetState {
  return withBudgetLock(() => {
    const state = emptyState();
    writeStateUnlocked(state);
    return state;
  });
}
