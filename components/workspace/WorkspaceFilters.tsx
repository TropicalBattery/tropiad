"use client";

import { format, parseISO } from "date-fns";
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
  type WorkspaceViewMode,
} from "@/lib/content/workspace";
import { cn } from "@/lib/utils";

type WorkspaceFiltersProps = {
  filters: Filters;
  weeks: string[];
  view: WorkspaceViewMode;
  onChange: (patch: Partial<Filters>) => void;
  onViewChange: (view: WorkspaceViewMode) => void;
  onClear: () => void;
  hasActiveFilters: boolean;
};

function weekLabel(week: string): string {
  try {
    return `Week of ${format(parseISO(week), "MMM d, yyyy")}`;
  } catch {
    return week;
  }
}

export function WorkspaceFilters({
  filters,
  weeks,
  view,
  onChange,
  onViewChange,
  onClear,
  hasActiveFilters,
}: WorkspaceFiltersProps) {
  return (
    <div className="flex flex-col gap-3 lg:flex-row lg:items-center">
      <div className="relative min-w-0 flex-1">
        <Search
          className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-text-muted"
          aria-hidden
        />
        <Input
          type="search"
          value={filters.q}
          onChange={(event) => onChange({ q: event.target.value })}
          placeholder="Search ideas, captions, platforms…"
          aria-label="Search content"
          className="pl-9"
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
          <SelectTrigger className="h-10 w-[130px]" aria-label="Content type">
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
            <SelectTrigger className="h-10 w-[190px]" aria-label="Cycle week">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All weeks</SelectItem>
              {weeks.map((week) => (
                <SelectItem key={week} value={week}>
                  {weekLabel(week)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        ) : null}

        <Button
          type="button"
          size="sm"
          variant={filters.includeArchived ? "secondary" : "ghost"}
          aria-pressed={filters.includeArchived}
          className="h-10"
          onClick={() => onChange({ includeArchived: !filters.includeArchived })}
        >
          Show archived
        </Button>

        {hasActiveFilters ? (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="h-10"
            onClick={onClear}
          >
            <X aria-hidden />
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
                "flex h-9 w-9 items-center justify-center rounded-md transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tbc-red/30",
                view === value
                  ? "bg-bg-surface-hover text-tbc-red"
                  : "text-text-muted hover:text-text-primary"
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
