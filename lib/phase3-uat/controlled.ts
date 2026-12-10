import { LIVE_UAT_MARKER_VALIDATION } from "@/lib/live-uat/constants";

/**
 * Phase 3 controlled Content Workspace UAT (local only).
 * Uses the already-deployed `__PHASE24_VAL_UAT__` marker so production
 * publishPost / approve guards on origin/main block social publishing.
 */

export const PHASE3_CONTROLLED_UAT_WEEK_START = "2099-12-06"; // Monday, isolated from real weeks
export const OVERSTOCK_CONTROLLED_UAT_WEEK_START = "2099-12-13"; // Separate isolated scope for 9-concept Overstock UAT
export const FINAL_UAT_WEEK_START = "2099-12-20"; // Clean-slate isolated scope for final end-to-end cinematic UAT
export const PHASE3_CONTROLLED_UAT_WEEK_STARTS = new Set<string>([
  PHASE3_CONTROLLED_UAT_WEEK_START,
  OVERSTOCK_CONTROLLED_UAT_WEEK_START,
  FINAL_UAT_WEEK_START,
]);

export function getActiveControlledUatWeekStart(): string {
  const explicitWeek = (process.env.PHASE3_UAT_WEEK_START ?? "").trim();
  if (explicitWeek && PHASE3_CONTROLLED_UAT_WEEK_STARTS.has(explicitWeek)) {
    return explicitWeek;
  }
  const raw = (process.env.PHASE3_OVERSTOCK_UAT ?? "").trim().toLowerCase();
  if (raw === "1" || raw === "true" || raw === "yes" || raw === "on") {
    return OVERSTOCK_CONTROLLED_UAT_WEEK_START;
  }
  return PHASE3_CONTROLLED_UAT_WEEK_START;
}

export function isControlledUatWeekStart(weekStart: string | null | undefined): boolean {
  if (!weekStart) return false;
  return PHASE3_CONTROLLED_UAT_WEEK_STARTS.has(weekStart);
}

export function isPhase3ControlledUatEnabled(): boolean {
  if (process.env.NODE_ENV === "production") return false;
  const raw = (process.env.PHASE3_CONTROLLED_UAT ?? "").trim().toLowerCase();
  return raw === "1" || raw === "true" || raw === "yes" || raw === "on";
}

/** Show marker-tagged UAT posts inside the authenticated Content Workspace locally. */
export function isPhase3WorkspaceUatVisible(): boolean {
  if (process.env.NODE_ENV === "production") return false;
  if (isPhase3ControlledUatEnabled()) return true;
  const raw = (process.env.PHASE3_WORKSPACE_UAT ?? "").trim().toLowerCase();
  return raw === "1" || raw === "true" || raw === "yes" || raw === "on";
}

export function phase3ControlledUatMarker(): string {
  return LIVE_UAT_MARKER_VALIDATION;
}

export function phase3ControlledUatMixGuidance(): string {
  return `
Phase 3 controlled UAT mix — generate exactly 7 concepts with this content_type distribution:
1) Image — authentic product composition (protected_product when a SKU is featured)
2) Image — educational or lifestyle still
3) Image — promotional or brand still
4) Carousel — genuine multi-slide educational or product story (intro/body/cta roles)
5) Carousel — genuine multi-slide promotional or tips story
6) Video — 25-30s cinematic vertical commercial (cinematic-kie) with live-action scenes, authentic product showcase, and Jamaican storytelling
7) Video — 25-30s cinematic vertical educational or lifestyle commercial (cinematic-kie) with realistic moving footage and clear voiceover

Do not invent warranties, free checks, or superiority claims.
Do not feature discontinued or out-of-stock products.
Prefix is applied server-side; do not invent alternate UAT markers.
`.trim();
}

export function mergeControlledUatTrendBrief<T extends Record<string, unknown>>(
  brief: T
): T & {
  live_uat: true;
  isolate_from_cron: true;
  phase3_controlled_uat: true;
  uat_marker: string;
} {
  return {
    ...brief,
    live_uat: true,
    isolate_from_cron: true,
    phase3_controlled_uat: true,
    uat_marker: phase3ControlledUatMarker(),
  };
}

export const PHASE3_UAT_CLAUDE_USD_CEILING = 3;
export const OVERSTOCK_UAT_CLAUDE_USD_CEILING = 2;
export const FINAL_UAT_CLAUDE_USD_CEILING = 2;
export const PHASE3_UAT_CLOUDFLARE_MAX = 7;

export function getActiveControlledUatClaudeCeilingUsd(): number {
  if (getActiveControlledUatWeekStart() === FINAL_UAT_WEEK_START) {
    return FINAL_UAT_CLAUDE_USD_CEILING;
  }
  const raw = (process.env.PHASE3_OVERSTOCK_UAT ?? "").trim().toLowerCase();
  if (raw === "1" || raw === "true" || raw === "yes" || raw === "on") {
    return OVERSTOCK_UAT_CLAUDE_USD_CEILING;
  }
  return PHASE3_UAT_CLAUDE_USD_CEILING;
}
