"use client";

import { ChevronDown } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import type { ContentUxStatus } from "@/lib/content/status";
import type {
  WorkspaceStatusFilter,
  WorkspaceSummaryCounts,
} from "@/lib/content/workspace";
import { cn } from "@/lib/utils";

const PRIMARY_TABS: Array<{
  key: WorkspaceStatusFilter;
  label: string;
}> = [
  { key: "active", label: "All" },
  { key: "ready_for_review", label: "Ready for review" },
  { key: "needs_attention", label: "Failed" },
  { key: "approved", label: "Approved" },
  { key: "scheduled", label: "Scheduled" },
];

const MORE_STATUS_OPTIONS: Array<{
  key: ContentUxStatus;
  label: string;
}> = [
  { key: "ideas", label: "Idea" },
  { key: "waiting", label: "Queued" },
  { key: "generating", label: "In production" },
  { key: "changes_requested", label: "Changes requested" },
];

type WorkspaceSummaryProps = {
  summary: WorkspaceSummaryCounts;
  value: WorkspaceStatusFilter;
  onChange: (status: WorkspaceStatusFilter) => void;
};

function CountBadge({
  count,
  errorTone = false,
}: {
  count: number;
  errorTone?: boolean;
}) {
  if (count <= 0) return null;
  return (
    <span
      className={cn(
        "inline-flex min-w-[1.25rem] items-center justify-center rounded-full px-1.5 py-0.5 text-xs font-medium tabular-nums",
        errorTone
          ? "bg-tbc-red/10 text-tbc-red"
          : "bg-muted text-muted-foreground"
      )}
    >
      {count}
    </span>
  );
}

export function WorkspaceSummary({
  summary,
  value,
  onChange,
}: WorkspaceSummaryProps) {
  const [moreOpen, setMoreOpen] = useState(false);
  const moreRef = useRef<HTMLDivElement>(null);

  const activeMoreOption = MORE_STATUS_OPTIONS.find((opt) => opt.key === value);
  const moreTotalCount = MORE_STATUS_OPTIONS.reduce(
    (sum, opt) => sum + (summary.byStatus[opt.key] ?? 0),
    0
  );

  useEffect(() => {
    if (!moreOpen) return;
    function handleOutsideClick(event: MouseEvent) {
      if (moreRef.current && !moreRef.current.contains(event.target as Node)) {
        setMoreOpen(false);
      }
    }
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setMoreOpen(false);
      }
    }
    document.addEventListener("mousedown", handleOutsideClick);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handleOutsideClick);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [moreOpen]);

  function getTabCount(key: WorkspaceStatusFilter): number {
    if (key === "active") return summary.active;
    if (key === "all") return summary.total;
    return summary.byStatus[key] ?? 0;
  }

  return (
    <nav
      aria-label="Content status filter"
      className="flex items-center border-b border-border-subtle"
    >
      <div className="flex min-w-0 items-center gap-x-1 overflow-x-auto [-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        {PRIMARY_TABS.map((tab) => {
          const selected = value === tab.key;
          const count = getTabCount(tab.key);
          return (
            <button
              key={tab.key}
              type="button"
              onClick={() => {
                setMoreOpen(false);
                onChange(tab.key);
              }}
              aria-current={selected ? "page" : undefined}
              className={cn(
                "relative inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap border-b-2 px-3 py-2.5 text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1",
                selected
                  ? "border-tbc-red font-medium text-foreground"
                  : "border-transparent font-normal text-muted-foreground hover:text-foreground"
              )}
            >
              <span>{tab.label}</span>
              <CountBadge
                count={count}
                errorTone={tab.key === "needs_attention"}
              />
            </button>
          );
        })}
      </div>

      <div ref={moreRef} className="relative shrink-0">
        <button
          type="button"
          aria-haspopup="menu"
          aria-expanded={moreOpen}
          onClick={() => setMoreOpen((open) => !open)}
          className={cn(
            "inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap border-b-2 px-3 py-2.5 text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1",
            activeMoreOption
              ? "border-tbc-red font-medium text-foreground"
              : "border-transparent font-normal text-muted-foreground hover:text-foreground"
          )}
        >
          <span>{activeMoreOption ? activeMoreOption.label : "More"}</span>
          <CountBadge
            count={
              activeMoreOption
                ? summary.byStatus[activeMoreOption.key] ?? 0
                : moreTotalCount
            }
          />
          <ChevronDown
            className={cn(
              "h-3.5 w-3.5 text-muted-foreground transition-transform",
              moreOpen && "rotate-180"
            )}
            aria-hidden
          />
        </button>

        {moreOpen ? (
          <div
            role="menu"
            aria-label="Additional statuses"
            className="absolute right-0 top-full z-40 mt-1.5 w-56 rounded-lg border border-border-subtle bg-popover p-1 text-popover-foreground shadow-md sm:left-0 sm:right-auto"
          >
            {MORE_STATUS_OPTIONS.map((opt) => {
              const count = summary.byStatus[opt.key] ?? 0;
              const selected = value === opt.key;
              return (
                <button
                  key={opt.key}
                  type="button"
                  role="menuitemradio"
                  aria-checked={selected}
                  onClick={() => {
                    onChange(opt.key);
                    setMoreOpen(false);
                  }}
                  className={cn(
                    "flex w-full items-center justify-between rounded-md px-2.5 py-2 text-left text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                    selected
                      ? "bg-muted font-medium text-foreground"
                      : "text-muted-foreground hover:bg-muted/60 hover:text-foreground"
                  )}
                >
                  <span>{opt.label}</span>
                  <CountBadge count={count} />
                </button>
              );
            })}
          </div>
        ) : null}
      </div>
    </nav>
  );
}
