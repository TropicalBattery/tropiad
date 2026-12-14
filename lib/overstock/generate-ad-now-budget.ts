import { estimateClaudeCost } from "@/lib/agents/cost-tracking";
import { STANDALONE_AD_MAX_EXPENDITURE_USD } from "@/lib/overstock/generate-ad-now-estimate";

export const STANDALONE_CONCEPT_MAX_OUTPUT_TOKENS = 1800;
export const STANDALONE_CAPTION_MAX_OUTPUT_TOKENS = 1000;
export const STANDALONE_VISUAL_PROMPT_MAX_OUTPUT_TOKENS = 512;

export const STANDALONE_BUDGET_LEDGER_KEY = "standalone_generate_ad_now_budget";

export type StandaloneBudgetStep =
  | "concept"
  | "caption"
  | "visual_prompt";

export type StandaloneBudgetEntry = {
  step: StandaloneBudgetStep;
  kind: "actual" | "uncertain";
  usd: number;
  inputTokens: number;
  maxOutputTokens: number;
  at: string;
};

export type StandaloneBudgetReservation = {
  id: string;
  step: StandaloneBudgetStep;
  upperBoundUsd: number;
  inputTokens: number;
  maxOutputTokens: number;
  startedAt: string;
};

export type StandaloneBudgetLedger = {
  ceilingUsd: number;
  incurredUsd: number;
  reservedUsd: number;
  version: number;
  openReservation: StandaloneBudgetReservation | null;
  entries: StandaloneBudgetEntry[];
};

export type StandaloneBudgetStore = {
  load: () => Promise<StandaloneBudgetLedger | null>;
  save: (
    ledger: StandaloneBudgetLedger,
    expectedVersion: number
  ) => Promise<boolean>;
};

export class StandaloneBudgetExceededError extends Error {
  readonly requiredBudgetUsd: number;
  readonly ceilingUsd: number;
  readonly incurredUsd: number;
  readonly upperBoundUsd: number;

  constructor(params: {
    step: StandaloneBudgetStep;
    requiredBudgetUsd: number;
    ceilingUsd: number;
    incurredUsd: number;
    upperBoundUsd: number;
  }) {
    super(
      `Generate Ad Now ${params.step} blocked: conservative cost upper bound $${params.upperBoundUsd.toFixed(4)} exceeds the remaining authorized budget. Required budget $${params.requiredBudgetUsd.toFixed(4)}; authorized ceiling $${params.ceilingUsd.toFixed(2)}.`
    );
    this.name = "StandaloneBudgetExceededError";
    this.requiredBudgetUsd = params.requiredBudgetUsd;
    this.ceilingUsd = params.ceilingUsd;
    this.incurredUsd = params.incurredUsd;
    this.upperBoundUsd = params.upperBoundUsd;
  }
}

export function getStandaloneAdMaxExpenditureUsd(
  env: NodeJS.ProcessEnv = process.env
): number {
  const raw = env.STANDALONE_AD_MAX_EXPENDITURE_USD?.trim();
  if (!raw) return STANDALONE_AD_MAX_EXPENDITURE_USD;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return STANDALONE_AD_MAX_EXPENDITURE_USD;
  }
  return parsed;
}

export function claudeCallUpperBoundUsd(
  inputTokens: number,
  maxOutputTokens: number
): number {
  const safeInput = Math.max(0, Math.ceil(inputTokens));
  const safeOutput = Math.max(0, Math.ceil(maxOutputTokens));
  return Number(estimateClaudeCost(safeInput, safeOutput).toFixed(6));
}

export function emptyStandaloneBudgetLedger(
  ceilingUsd = getStandaloneAdMaxExpenditureUsd()
): StandaloneBudgetLedger {
  return {
    ceilingUsd,
    incurredUsd: 0,
    reservedUsd: 0,
    version: 0,
    openReservation: null,
    entries: [],
  };
}

export function readStandaloneBudgetLedger(
  snapshot: unknown,
  ceilingUsd = getStandaloneAdMaxExpenditureUsd()
): StandaloneBudgetLedger {
  if (!snapshot || typeof snapshot !== "object" || Array.isArray(snapshot)) {
    return emptyStandaloneBudgetLedger(ceilingUsd);
  }
  const raw = (snapshot as Record<string, unknown>)[STANDALONE_BUDGET_LEDGER_KEY];
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return emptyStandaloneBudgetLedger(ceilingUsd);
  }
  const row = raw as Partial<StandaloneBudgetLedger>;
  return {
    ceilingUsd:
      typeof row.ceilingUsd === "number" && row.ceilingUsd > 0
        ? row.ceilingUsd
        : ceilingUsd,
    incurredUsd: Math.max(0, Number(row.incurredUsd ?? 0) || 0),
    reservedUsd: Math.max(0, Number(row.reservedUsd ?? 0) || 0),
    version: Math.max(0, Number(row.version ?? 0) || 0),
    openReservation:
      row.openReservation && typeof row.openReservation === "object"
        ? (row.openReservation as StandaloneBudgetReservation)
        : null,
    entries: Array.isArray(row.entries) ? row.entries : [],
  };
}

export function writeStandaloneBudgetSnapshot(
  existing: unknown,
  ledger: StandaloneBudgetLedger
): Record<string, unknown> {
  const base =
    existing && typeof existing === "object" && !Array.isArray(existing)
      ? { ...(existing as Record<string, unknown>) }
      : {};
  base[STANDALONE_BUDGET_LEDGER_KEY] = ledger;
  return base;
}

export function remainingStandaloneBudgetUsd(
  ledger: StandaloneBudgetLedger
): number {
  return Number(
    (ledger.ceilingUsd - ledger.incurredUsd - ledger.reservedUsd).toFixed(6)
  );
}

function money(value: number): number {
  return Number(value.toFixed(6));
}

export function isUncertainProviderFailure(error: unknown): boolean {
  const message =
    error instanceof Error ? error.message.toLowerCase() : String(error).toLowerCase();
  const name = error instanceof Error ? error.name.toLowerCase() : "";
  return (
    name.includes("timeout") ||
    name.includes("abort") ||
    message.includes("timeout") ||
    message.includes("timed out") ||
    message.includes("econnreset") ||
    message.includes("socket hang up") ||
    message.includes("network") ||
    message.includes("fetch failed") ||
    /\b5\d\d\b/.test(message)
  );
}

export function createStandaloneBudgetController(params: {
  store: StandaloneBudgetStore;
  ceilingUsd?: number;
  now?: () => Date;
  staleReservationMs?: number;
}) {
  const ceilingUsd = params.ceilingUsd ?? getStandaloneAdMaxExpenditureUsd();
  const now = params.now ?? (() => new Date());
  const staleReservationMs = params.staleReservationMs ?? 4 * 60 * 1000;

  async function loadLedger(): Promise<StandaloneBudgetLedger> {
    const loaded = await params.store.load();
    const ledger = loaded ?? emptyStandaloneBudgetLedger(ceilingUsd);
    if (ledger.ceilingUsd !== ceilingUsd) {
      return { ...ledger, ceilingUsd };
    }
    return ledger;
  }

  async function persist(
    next: StandaloneBudgetLedger,
    expectedVersion: number
  ): Promise<StandaloneBudgetLedger> {
    const saved = await params.store.save(next, expectedVersion);
    if (!saved) {
      throw new Error(
        "Generate Ad Now budget reservation lost a concurrent update. Refusing the paid provider call."
      );
    }
    return next;
  }

  async function absorbStaleReservation(
    ledger: StandaloneBudgetLedger
  ): Promise<StandaloneBudgetLedger> {
    const open = ledger.openReservation;
    if (!open) return ledger;
    const started = Date.parse(open.startedAt);
    const age = Number.isFinite(started) ? now().getTime() - started : staleReservationMs;
    if (age < staleReservationMs) {
      throw new Error(
        "Generate Ad Now already has a paid provider call in progress. Concurrent requests cannot bypass the expenditure ceiling."
      );
    }
    const incurredUsd = money(ledger.incurredUsd + open.upperBoundUsd);
    return {
      ...ledger,
      incurredUsd,
      reservedUsd: 0,
      openReservation: null,
      entries: [
        ...ledger.entries,
        {
          step: open.step,
          kind: "uncertain",
          usd: open.upperBoundUsd,
          inputTokens: open.inputTokens,
          maxOutputTokens: open.maxOutputTokens,
          at: now().toISOString(),
        },
      ],
    };
  }

  return {
    async snapshot(): Promise<StandaloneBudgetLedger> {
      return loadLedger();
    },
    async authorize(paramsAuthorize: {
      step: StandaloneBudgetStep;
      inputTokens: number;
      maxOutputTokens: number;
    }): Promise<StandaloneBudgetReservation> {
      const current = await absorbStaleReservation(await loadLedger());
      const upperBoundUsd = claudeCallUpperBoundUsd(
        paramsAuthorize.inputTokens,
        paramsAuthorize.maxOutputTokens
      );
      const projected = money(current.incurredUsd + current.reservedUsd + upperBoundUsd);
      if (projected > current.ceilingUsd + 1e-9) {
        throw new StandaloneBudgetExceededError({
          step: paramsAuthorize.step,
          requiredBudgetUsd: projected,
          ceilingUsd: current.ceilingUsd,
          incurredUsd: current.incurredUsd,
          upperBoundUsd,
        });
      }
      const reservation: StandaloneBudgetReservation = {
        id: `${paramsAuthorize.step}-${now().getTime()}-${current.version + 1}`,
        step: paramsAuthorize.step,
        upperBoundUsd,
        inputTokens: paramsAuthorize.inputTokens,
        maxOutputTokens: paramsAuthorize.maxOutputTokens,
        startedAt: now().toISOString(),
      };
      const next: StandaloneBudgetLedger = {
        ...current,
        version: current.version + 1,
        reservedUsd: upperBoundUsd,
        openReservation: reservation,
      };
      await persist(next, current.version);
      return reservation;
    },
    async settleActual(
      reservation: StandaloneBudgetReservation,
      actualUsd: number
    ): Promise<void> {
      const current = await loadLedger();
      if (current.openReservation?.id !== reservation.id) {
        throw new Error(
          "Generate Ad Now budget reservation is no longer open. Refusing to continue paid generation."
        );
      }
      const usd = money(Math.max(0, actualUsd));
      await persist(
        {
          ...current,
          version: current.version + 1,
          incurredUsd: money(current.incurredUsd + usd),
          reservedUsd: 0,
          openReservation: null,
          entries: [
            ...current.entries,
            {
              step: reservation.step,
              kind: "actual",
              usd,
              inputTokens: reservation.inputTokens,
              maxOutputTokens: reservation.maxOutputTokens,
              at: now().toISOString(),
            },
          ],
        },
        current.version
      );
    },
    async settleUncertain(reservation: StandaloneBudgetReservation): Promise<void> {
      const current = await loadLedger();
      if (current.openReservation?.id !== reservation.id) return;
      await persist(
        {
          ...current,
          version: current.version + 1,
          incurredUsd: money(current.incurredUsd + reservation.upperBoundUsd),
          reservedUsd: 0,
          openReservation: null,
          entries: [
            ...current.entries,
            {
              step: reservation.step,
              kind: "uncertain",
              usd: reservation.upperBoundUsd,
              inputTokens: reservation.inputTokens,
              maxOutputTokens: reservation.maxOutputTokens,
              at: now().toISOString(),
            },
          ],
        },
        current.version
      );
    },
    async settleNoCharge(reservation: StandaloneBudgetReservation): Promise<void> {
      const current = await loadLedger();
      if (current.openReservation?.id !== reservation.id) return;
      await persist(
        {
          ...current,
          version: current.version + 1,
          reservedUsd: 0,
          openReservation: null,
        },
        current.version
      );
    },
    async resetForNewAdvertisement(): Promise<void> {
      const current = await loadLedger();
      await persist(
        {
          ...emptyStandaloneBudgetLedger(ceilingUsd),
          version: current.version + 1,
        },
        current.version
      );
    },
  };
}

export type StandaloneBudgetController = ReturnType<
  typeof createStandaloneBudgetController
>;

export async function countClaudeInputTokens(params: {
  countTokens: (body: Record<string, unknown>) => Promise<{ input_tokens: number }>;
  body: Record<string, unknown>;
}): Promise<number> {
  const counted = await params.countTokens(params.body);
  if (!Number.isFinite(counted.input_tokens) || counted.input_tokens < 0) {
    throw new Error(
      "Generate Ad Now could not count input tokens. Refusing the paid provider call."
    );
  }
  return Math.ceil(counted.input_tokens);
}

export async function withStandalonePaidClaudeCall<T>(params: {
  budget: StandaloneBudgetController;
  step: StandaloneBudgetStep;
  inputTokens: number;
  maxOutputTokens: number;
  call: () => Promise<T>;
  actualCostUsd: (result: T) => number | null;
}): Promise<T> {
  const reservation = await params.budget.authorize({
    step: params.step,
    inputTokens: params.inputTokens,
    maxOutputTokens: params.maxOutputTokens,
  });
  try {
    const result = await params.call();
    const actual = params.actualCostUsd(result);
    if (actual == null) {
      await params.budget.settleUncertain(reservation);
    } else {
      await params.budget.settleActual(reservation, actual);
    }
    return result;
  } catch (error) {
    if (isUncertainProviderFailure(error)) {
      await params.budget.settleUncertain(reservation);
    } else {
      await params.budget.settleNoCharge(reservation);
    }
    throw error;
  }
}
