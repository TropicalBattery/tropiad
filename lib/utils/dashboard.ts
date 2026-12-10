import { endOfWeek, format, startOfWeek } from "date-fns";

export const PLATFORM_STYLES: Record<string, string> = {
  Instagram: "status-pill status-pill-platform",
  LinkedIn: "status-pill status-pill-platform",
  X: "status-pill status-pill-platform",
  Facebook: "status-pill status-pill-platform",
};

export function getPlatformStyle(platform: string): string {
  return PLATFORM_STYLES[platform] ?? "status-pill status-pill-platform";
}

export const JAMAICA_TIMEZONE = "America/Jamaica";

/**
 * Compute the Monday (`yyyy-MM-dd`) of the calendar week containing `date`
 * in Jamaica's timezone (`America/Jamaica`, UTC-5 year-round).
 * Safe on UTC Vercel servers where Sunday evening JA is already Monday UTC.
 */
export function getJamaicaWeekStartIso(date = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: JAMAICA_TIMEZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);
  const year = Number(parts.find((p) => p.type === "year")?.value);
  const month = Number(parts.find((p) => p.type === "month")?.value);
  const day = Number(parts.find((p) => p.type === "day")?.value);
  const jaDateUtc = new Date(Date.UTC(year, month - 1, day));
  const dow = jaDateUtc.getUTCDay(); // 0=Sun, 1=Mon, ..., 6=Sat
  const offsetToMonday = dow === 0 ? -6 : 1 - dow;
  jaDateUtc.setUTCDate(jaDateUtc.getUTCDate() + offsetToMonday);
  return jaDateUtc.toISOString().slice(0, 10);
}

export function getCurrentWeekStart(date = new Date()): Date {
  return startOfWeek(date, { weekStartsOn: 1 });
}

export function getWeekRangeLabel(date = new Date()): string {
  const start = getCurrentWeekStart(date);
  const end = endOfWeek(date, { weekStartsOn: 1 });
  return `${format(start, "MMM d")} – ${format(end, "MMM d, yyyy")}`;
}

export function getWeekStartIso(date = new Date()): string {
  return getJamaicaWeekStartIso(date);
}

export function formatScheduledAt(
  scheduledAt: string | null,
  timezone: string
): string {
  if (!scheduledAt) {
    return "Not scheduled";
  }

  return formatScheduleDisplay(scheduledAt, timezone);
}

export function formatScheduleDisplay(
  scheduledAt: string,
  timezone: string
): string {
  const dateFormatter = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    weekday: "short",
    month: "short",
    day: "numeric",
  });
  const timeFormatter = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    hour: "numeric",
    minute: "2-digit",
  });
  const instant = new Date(scheduledAt);

  return `${dateFormatter.format(instant)} - ${timeFormatter.format(instant)}`;
}

export function toIsoFromLocalDateTime(value: string): string {
  return new Date(value).toISOString();
}

export function pipelineStageLabel(status: string | undefined): string {
  switch (status) {
    case "ideation":
      return "Generating concepts";
    case "gate1":
      return "Awaiting concept approval";
    case "copywriting":
      return "Writing copy & visuals";
    case "gate2":
      return "Awaiting post approval";
    case "scheduling":
      return "Scheduling posts";
    case "published":
      return "Published this week";
    case "completed":
      return "Cycle complete";
    default:
      return status ? status.replace(/_/g, " ") : "Idle";
  }
}
