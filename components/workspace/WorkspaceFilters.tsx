"use client";

import { addDays, format, parseISO } from "date-fns";
import { LayoutGrid, List, Search, X } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  isWorkspaceTypeFilter,
  type WorkspaceFilters as Filters,
  type WorkspaceStatusFilter,
  type WorkspaceSummaryCounts,
  type WorkspaceViewMode,
} from "@/lib/content/workspace";
import { cn } from "@/lib/utils";

const ARCHIVE_STATUS_OPTIONS: Array<{
  value: "all" | "published" | "rejected" | "archived";
  label: string;
}> = [
  { value: "all", label: "All archived & history" },
  { value: "published", label: "Published" },
  { value: "rejected", label: "Rejected" },
  { value: "archived", label: "Archived" },
];

type WorkspaceFiltersProps = {
  filters: Filters;
  weeks: string[];
  currentWeek?: string;
  view: WorkspaceViewMode;
  summary?: WorkspaceSummaryCounts;
  onChange: (patch: Partial<Filters>) => void;
  onViewChange: (view: WorkspaceViewMode) => void;
  onClear: () => void;
  hasActiveFilters: boolean;
};

/**
 * Format a campaign week start (YYYY-MM-DD) as a compact, non-truncating range
 * such as "Dec 7–13", "Nov 30 – Dec 6", or "Dec 13–19, 2099" when the year
 * differs from the current calendar year.
 */
export function formatCampaignWeekRange(week: string): string {
  try {
    const start = parseISO(week);
    if (Number.isNaN(start.getTime())) return week;
    const end = addDays(start, 6);
    const sameMonth = start.getMonth() === end.getMonth();
    const sameYear = start.getFullYear() === end.getFullYear();
    const currentYear = new Date().getFullYear();
    const showYear =
      start.getFullYear() !== currentYear || end.getFullYear() !== currentYear;

    if (sameMonth && sameYear) {
      const base = `${format(start, "MMM d")}–${format(end, "d")}`;
      return showYear ? `${base}, ${format(end, "yyyy")}` : base;
    }
    if (sameYear) {
      const base = `${format(start, "MMM d")} – ${format(end, "MMM d")}`;
      return showYear ? `${base}, ${format(end, "yyyy")}` : base;
    }
    return `${format(start, "MMM d, yyyy")} – ${format(end, "MMM d, yyyy")}`;
  } catch {
    return week;
  }
}

export function WorkspaceFilters({
  filters,
  weeks,
  currentWeek,
  view,
  summary,
  onChange,
  onViewChange,
  onClear,
  hasActiveFilters,
}: WorkspaceFiltersProps) {
  const isArchivedStatus =
    filters.status === "published" ||
    filters.status === "rejected" ||
    filters.status === "archived";

  const archiveDropdownValue: "all" | "published" | "rejected" | "archived" =
    filters.status === "published" ||
    filters.status === "rejected" ||
    filters.status === "archived"
      ? filters.status
      : "all";

  function handleToggleArchived() {
    const next = !filters.includeArchived;
    if (!next && isArchivedStatus) {
      onChange({ includeArchived: false, status: "active" });
      return;
    }
    onChange({ includeArchived: next });
  }

  function handleArchiveStatusChange(val: string) {
    if (val === "all") {
      onChange({ status: "all" as WorkspaceStatusFilter, includeArchived: true });
      return;
    }
    if (val === "published" || val === "rejected" || val === "archived") {
      onChange({ status: val, includeArchived: true });
    }
  }

  return (
    <div className="flex flex-col gap-2.5 lg:flex-row lg:items-center">
      <div className="relative min-w-0 flex-1">
        <Search
          className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground"
          aria-hidden
        />
        <Input
          type="search"
          value={filters.q}
          onChange={(event) => onChange({ q: event.target.value })}
          placeholder="Search ideas, captions, platforms…"
          aria-label="Search content"
          className="h-9 pl-9 text-sm"
        />
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <Select
          value={filters.type}
          onValueChange={(value) => {
            if (isWorkspaceTypeFilter(value)) {
              onChange({ type: value });
            }
          }}
        >
          <SelectTrigger className="h-9 w-[124px] text-sm" aria-label="Content type">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All types</SelectItem>
            <SelectItem value="image">Image</SelectItem>
            <SelectItem value="video">Video</SelectItem>
            <SelectItem value="carousel">Carousel</SelectItem>
          </SelectContent>
        </Select>

        {weeks.length > 0 ? (
          <Select
            value={filters.week}
            onValueChange={(value) => onChange({ week: value })}
          >
            <SelectTrigger
              className="h-9 w-auto min-w-[185px] whitespace-nowrap text-sm"
              aria-label="Campaign week"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All campaigns</SelectItem>
              {weeks.map((week) => {
                const range = formatCampaignWeekRange(week);
                const uatSuffix = week >= "2099-01-01" ? " (UAT)" : "";
                const prefix =
                  currentWeek && week === currentWeek
                    ? "Current · "
                    : week === weeks[0]
                      ? "Latest · "
                      : "";
                return (
                  <SelectItem key={week} value={week}>
                    {`${prefix}${range}${uatSuffix}`}
                  </SelectItem>
                );
              })}
            </SelectContent>
          </Select>
        ) : null}

        <Button
          type="button"
          size="sm"
          variant="outline"
          aria-pressed={filters.includeArchived}
          className={cn(
            "h-9 whitespace-nowrap font-normal text-foreground hover:border-foreground/20 hover:bg-muted",
            filters.includeArchived && "border-foreground/25 bg-muted font-medium"
          )}
          onClick={handleToggleArchived}
        >
          Show archived
        </Button>

        {filters.includeArchived ? (
          <Select
            value={archiveDropdownValue}
            onValueChange={handleArchiveStatusChange}
          >
            <SelectTrigger
              className="h-9 w-auto min-w-[175px] whitespace-nowrap text-sm"
              aria-label="Archived status filter"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {ARCHIVE_STATUS_OPTIONS.map((opt) => {
                const count =
                  opt.value === "all"
                    ? (summary?.byStatus.published ?? 0) +
                      (summary?.byStatus.rejected ?? 0) +
                      (summary?.byStatus.archived ?? 0)
                    : (summary?.byStatus[opt.value] ?? 0);
                return (
                  <SelectItem key={opt.value} value={opt.value}>
                    {count > 0 ? `${opt.label} (${count})` : opt.label}
                  </SelectItem>
                );
              })}
            </SelectContent>
          </Select>
        ) : null}

        {hasActiveFilters ? (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="h-9 text-muted-foreground hover:text-foreground"
            onClick={onClear}
          >
            <X className="h-3.5 w-3.5" aria-hidden />
            Clear
          </Button>
        ) : null}

        <div
          className="ml-auto flex rounded-lg border border-border-subtle bg-bg-surface p-0.5"
          role="group"
          aria-label="Layout"
        >
          {(
            [
              { value: "grid", label: "Grid view", Icon: LayoutGrid },
              { value: "list", label: "List view", Icon: List },
            ] as const
          ).map(({ value, label, Icon }) => (
            <button
              key={value}
              type="button"
              aria-label={label}
              aria-pressed={view === value}
              onClick={() => onViewChange(value)}
              className={cn(
                "flex h-8 w-8 items-center justify-center rounded-md transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                view === value
                  ? "bg-muted text-foreground"
                  : "text-muted-foreground hover:text-foreground"
              )}
            >
              <Icon className="h-4 w-4" aria-hidden />
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
