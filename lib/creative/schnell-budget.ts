import { mkdirSync, readFileSync, writeFileSync, existsSync } from "fs";
import { dirname, resolve } from "path";

/**
 * Hard ceiling for Flux Schnell image requests in this local process / shared
 * counter file. Defaults to 0 (block) unless CREATIVE_SCHNELL_MAX_REQUESTS is set.
 * Survives Next.js route reloads via a workspace counter file.
 */
const COUNTER_PATH = resolve(
  process.cwd(),
  "reports/phase2-live-uat/.schnell-request-count.json"
);

export type SchnellBudgetState = {
  max: number;
  used: number;
  remaining: number;
};

function readCounter(): number {
  try {
    if (!existsSync(COUNTER_PATH)) return 0;
    const raw = JSON.parse(readFileSync(COUNTER_PATH, "utf8")) as {
      used?: number;
    };
    return Math.max(0, Number(raw.used) || 0);
  } catch {
    return 0;
  }
}

function writeCounter(used: number): void {
  mkdirSync(dirname(COUNTER_PATH), { recursive: true });
  writeFileSync(
    COUNTER_PATH,
    JSON.stringify(
      {
        used,
        updatedAt: new Date().toISOString(),
      },
      null,
      2
    )
  );
}

export function getSchnellMaxRequests(): number {
  const raw = process.env.CREATIVE_SCHNELL_MAX_REQUESTS;
  if (raw == null || raw.trim() === "") {
    // Fail closed when Schnell is enabled without an explicit ceiling.
    return process.env.CREATIVE_FLUX_SCHNELL_ENABLED === "true" ? 0 : 0;
  }
  const n = Number.parseInt(raw, 10);
  return Number.isFinite(n) && n >= 0 ? n : 0;
}

export function getSchnellBudgetState(): SchnellBudgetState {
  const max = getSchnellMaxRequests();
  const used = readCounter();
  return {
    max,
    used,
    remaining: Math.max(0, max - used),
  };
}

export function assertSchnellBudgetAvailable(label = "Flux Schnell"): void {
  const state = getSchnellBudgetState();
  if (state.max <= 0) {
    throw new Error(
      `${label} blocked: CREATIVE_SCHNELL_MAX_REQUESTS is ${state.max}. Set an explicit positive ceiling before chargeable generation.`
    );
  }
  if (state.used >= state.max) {
    throw new Error(
      `${label} budget exhausted (${state.used}/${state.max}). Additional chargeable regeneration requires explicit authorization.`
    );
  }
}

/** Reserve one Schnell slot before the provider call. */
export function consumeSchnellBudget(label = "Flux Schnell"): SchnellBudgetState {
  assertSchnellBudgetAvailable(label);
  const next = readCounter() + 1;
  writeCounter(next);
  return getSchnellBudgetState();
}

export function resetSchnellBudgetForTests(): void {
  writeCounter(0);
}
