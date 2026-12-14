import { getJamaicaWeekStartIso } from "@/lib/utils/dashboard";

export type CampaignStartRun = {
  id: string;
  week_start: string;
  status: string;
};

export type CampaignStartAction = "start" | "view" | "progress" | "recover";

export type CampaignStartEligibility = {
  calendarWeekStart: string;
  targetWeek: string;
  currentWeekRun: CampaignStartRun | null;
  previousAwaitingRun: CampaignStartRun | null;
  canStartNewCampaign: boolean;
  action: CampaignStartAction;
};

const AWAITING_APPROVAL_STATUSES = new Set([
  "gate1_pending",
  "producing",
  "gate2_pending",
  "publishing",
]);

const VIEW_STATUSES = new Set([
  "gate1_pending",
  "producing",
  "gate2_pending",
  "publishing",
  "complete",
]);

/**
 * Production start target is the Jamaica calendar week.
 * Local controlled UAT keeps the isolated UAT week used by campaign creation.
 */
export function resolveCampaignStartWeek(options: {
  controlledUatEnabled: boolean;
  uatWeekStart?: string | null;
  now?: Date;
}): { calendarWeekStart: string; targetWeek: string } {
  const calendarWeekStart = getJamaicaWeekStartIso(options.now);
  const uatWeek = options.uatWeekStart?.trim() ?? "";
  const targetWeek =
    options.controlledUatEnabled && uatWeek ? uatWeek : calendarWeekStart;
  return { calendarWeekStart, targetWeek };
}

export function resolveCampaignStartEligibility(params: {
  calendarWeekStart: string;
  targetWeek: string;
  runs: CampaignStartRun[];
}): CampaignStartEligibility {
  const currentWeekRun =
    params.runs.find((run) => run.week_start === params.targetWeek) ?? null;

  const previousAwaitingRun =
    params.runs
      .filter(
        (run) =>
          run.week_start !== params.targetWeek &&
          run.week_start < params.targetWeek &&
          AWAITING_APPROVAL_STATUSES.has(run.status)
      )
      .sort((left, right) => right.week_start.localeCompare(left.week_start))[0] ??
    null;

  if (!currentWeekRun) {
    return {
      calendarWeekStart: params.calendarWeekStart,
      targetWeek: params.targetWeek,
      currentWeekRun: null,
      previousAwaitingRun,
      canStartNewCampaign: true,
      action: "start",
    };
  }

  let action: CampaignStartAction = "view";
  if (currentWeekRun.status === "pending" || currentWeekRun.status === "running") {
    action = "progress";
  } else if (currentWeekRun.status === "failed") {
    action = "recover";
  } else if (!VIEW_STATUSES.has(currentWeekRun.status)) {
    action = "view";
  }

  return {
    calendarWeekStart: params.calendarWeekStart,
    targetWeek: params.targetWeek,
    currentWeekRun,
    previousAwaitingRun,
    canStartNewCampaign: false,
    action,
  };
}

export function campaignWorkspaceHref(slug: string, weekStart: string): string {
  return `/dashboard/${slug}/approve?week=${encodeURIComponent(weekStart)}`;
}
