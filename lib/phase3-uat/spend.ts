import {
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "fs";
import { resolve } from "path";

import { estimateClaudeCost } from "@/lib/agents/cost-tracking";
import {
  FINAL_UAT_WEEK_START,
  PHASE3_UAT_CLOUDFLARE_MAX,
  getActiveControlledUatClaudeCeilingUsd,
  getActiveControlledUatWeekStart,
  isPhase3ControlledUatEnabled,
  OVERSTOCK_CONTROLLED_UAT_WEEK_START,
} from "@/lib/phase3-uat/controlled";
import {
  assertLiveUatBudget,
  consumeLiveUatBudget,
  ensureLiveUatBudgetFile,
  initializeLiveUatBudgetForAuthorizedSession,
} from "@/lib/live-uat/budget";

type SpendState = {
  claudeEstimatedUsd: number;
  confirmedClaudeEstimatedUsd?: number;
  uncertainAllowanceUsd?: number;
  ceilingUsd: number;
  cloudflareMax: number;
  updatedAt: string;
  reconciliation?: Record<string, unknown>;
};

function spendPath(): string {
  const activeWeek = getActiveControlledUatWeekStart();
  const filename =
    activeWeek === FINAL_UAT_WEEK_START
      ? "spend-final-2099-12-20.json"
      : activeWeek === OVERSTOCK_CONTROLLED_UAT_WEEK_START
        ? "spend-overstock-2099-12-13.json"
        : "spend.json";
  return resolve(process.cwd(), "reports/phase3-controlled-uat", filename);
}

function readSpend(): SpendState {
  const ceilingUsd = getActiveControlledUatClaudeCeilingUsd();
  const fallback: SpendState = {
    claudeEstimatedUsd: 0,
    ceilingUsd,
    cloudflareMax: PHASE3_UAT_CLOUDFLARE_MAX,
    updatedAt: new Date().toISOString(),
  };
  try {
    if (!existsSync(spendPath())) return fallback;
    const raw = JSON.parse(readFileSync(spendPath(), "utf8")) as Partial<SpendState>;
    return {
      claudeEstimatedUsd: Number(raw.claudeEstimatedUsd ?? 0),
      ...(typeof raw.confirmedClaudeEstimatedUsd === "number"
        ? { confirmedClaudeEstimatedUsd: raw.confirmedClaudeEstimatedUsd }
        : {}),
      ...(typeof raw.uncertainAllowanceUsd === "number"
        ? { uncertainAllowanceUsd: raw.uncertainAllowanceUsd }
        : {}),
      ...(raw.reconciliation && typeof raw.reconciliation === "object"
        ? { reconciliation: raw.reconciliation }
        : {}),
      ceilingUsd,
      cloudflareMax: PHASE3_UAT_CLOUDFLARE_MAX,
      updatedAt: String(raw.updatedAt ?? fallback.updatedAt),
    };
  } catch {
    return fallback;
  }
}

function writeSpend(state: SpendState): void {
  const dir = resolve(process.cwd(), "reports/phase3-controlled-uat");
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    spendPath(),
    JSON.stringify(
      {
        ...state,
        updatedAt: new Date().toISOString(),
        note: "Phase 3 controlled UAT Claude spend ledger. Reset only between sessions.",
      },
      null,
      2
    )
  );
}

/** Ensure spend + Live UAT counters exist without wiping an active session. */
export function ensurePhase3ControlledUatBudgets(): void {
  if (!isPhase3ControlledUatEnabled()) return;
  ensureLiveUatBudgetFile();
  if (!existsSync(spendPath())) {
    writeSpend({
      claudeEstimatedUsd: 0,
      ceilingUsd: getActiveControlledUatClaudeCeilingUsd(),
      cloudflareMax: PHASE3_UAT_CLOUDFLARE_MAX,
      updatedAt: new Date().toISOString(),
    });
  }
}

/** Explicit reset only — do not call on every Generate campaign click. */
export function initializePhase3ControlledUatBudgets(): void {
  if (!isPhase3ControlledUatEnabled()) return;
  initializeLiveUatBudgetForAuthorizedSession();
  writeSpend({
    claudeEstimatedUsd: 0,
    ceilingUsd: getActiveControlledUatClaudeCeilingUsd(),
    cloudflareMax: PHASE3_UAT_CLOUDFLARE_MAX,
    updatedAt: new Date().toISOString(),
  });
}

export function assertPhase3ClaudeCeiling(
  additionalUsd: number,
  label: string
): void {
  if (!isPhase3ControlledUatEnabled()) return;
  const state = readSpend();
  const next = state.claudeEstimatedUsd + Math.max(0, additionalUsd);
  if (next > state.ceilingUsd + 1e-9) {
    throw new Error(
      `${label} blocked: Phase 3 controlled UAT Claude ceiling exceeded (would be $${next.toFixed(3)} / $${state.ceilingUsd.toFixed(2)}).`
    );
  }
}

export function recordPhase3ClaudeUsage(params: {
  inputTokens: number;
  outputTokens: number;
  label: string;
}): number {
  if (!isPhase3ControlledUatEnabled()) return 0;
  const cost = estimateClaudeCost(params.inputTokens, params.outputTokens);
  assertPhase3ClaudeCeiling(cost, params.label);
  const state = readSpend();
  state.claudeEstimatedUsd += cost;
  if (typeof state.confirmedClaudeEstimatedUsd === "number") {
    state.confirmedClaudeEstimatedUsd += cost;
  }
  writeSpend(state);
  return cost;
}

export function consumePhase3ControlledBudget(
  key:
    | "trend_research"
    | "ideation"
    | "caption"
    | "visual_prompt"
    | "claude_retry"
    | "cloudflare",
  label: string
): void {
  if (!isPhase3ControlledUatEnabled()) return;
  assertLiveUatBudget(key, label);
  consumeLiveUatBudget(key, label);
}
