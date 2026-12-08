"use client";

import {
  CONTENT_UX_STATUS_ORDER,
  type ContentUxStatus,
} from "@/lib/content/status";
import type {
  WorkspaceStatusFilter,
  WorkspaceSummaryCounts,
} from "@/lib/content/workspace";
import { cn } from "@/lib/utils";

const STATUS_LABELS: Record<ContentUxStatus, string> = {
  ideas: "Ideas",
  waiting: "Waiting",
  generating: "Generating",
  ready_for_review: "Ready for review",
  needs_attention: "Needs attention",
  changes_requested: "Changes requested",
  approved: "Approved",
  scheduled: "Scheduled",
  published: "Published",
  archived: "Archived",
};

type WorkspaceSummaryProps = {
  summary: WorkspaceSummaryCounts;
  value: WorkspaceStatusFilter;
  onChange: (status: WorkspaceStatusFilter) => void;
};

function Chip({
  label,
  count,
  selected,
  attention = false,
  onClick,
}: {
  label: string;
  count: number;
  selected: boolean;
  attention?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={selected}
      className={cn(
        "inline-flex shrink-0 items-center gap-1.5 rounded-full border px-3 py-1.5 text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tbc-red/30",
        selected
          ? "border-tbc-red bg-tbc-red text-white"
          : "border-border-subtle bg-bg-surface text-text-primary hover:bg-bg-surface-hover"
      )}
    >
      <span>{label}</span>
      <span
        className={cn(
          "font-mono text-xs tabular-nums",
          selected
            ? "text-white/85"
            : attention && count > 0
              ? "font-semibold text-tbc-red"
              : "text-text-muted"
        )}
      >
        {count}
      </span>
    </button>
  );
}

export function WorkspaceSummary({
  summary,
  value,
  onChange,
}: WorkspaceSummaryProps) {
  const statuses = CONTENT_UX_STATUS_ORDER.filter(
    (status) => summary.byStatus[status] > 0 || value === status
  );

  return (
    <div
      className="-mx-1 flex gap-2 overflow-x-auto px-1 pb-1"
      role="group"
      aria-label="Filter by status"
    >
      <Chip
        label="All active"
        count={summary.active}
        selected={value === "active"}
        onClick={() => onChange("active")}
      />
      {statuses.map((status) => (
        <Chip
          key={status}
          label={STATUS_LABELS[status]}
          count={summary.byStatus[status]}
          selected={value === status}
          attention={status === "needs_attention" || status === "ready_for_review"}
          onClick={() => onChange(status)}
        />
      ))}
    </div>
  );
}
