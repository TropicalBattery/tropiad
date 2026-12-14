import { format } from "date-fns";

/** Format a campaign week date without shifting date-only values across time zones. */
export function formatCampaignWeek(weekStart: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(weekStart);
  if (!match) return weekStart;
  const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  return format(date, "MMM d, yyyy");
}
