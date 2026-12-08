import { format, startOfWeek } from "date-fns";

import { isRetryableProductionPost } from "@/lib/approvals/production-status";
import { isLiveUatConcept } from "@/lib/live-uat/isolation";
import type { ContentRun, Post } from "@/lib/supabase/types";

import {
  CONTENT_UX_STATUS_ORDER,
  deriveContentUxStatus,
  isActiveWorkspaceStatus,
  type ContentUxStatus,
} from "./status";

/** `active` = everything not published/archived (default view). */
export type WorkspaceStatusFilter = ContentUxStatus | "active" | "all";
export type WorkspaceTypeFilter = "all" | "image" | "video" | "carousel";
export type WorkspaceViewMode = "grid" | "list";

export type WorkspaceFilters = {
  status: WorkspaceStatusFilter;
  type: WorkspaceTypeFilter;
  q: string;
  /** Run week_start (yyyy-MM-dd) or "all". */
  week: string;
  includeArchived: boolean;
};

export const DEFAULT_WORKSPACE_FILTERS: WorkspaceFilters = {
  status: "active",
  type: "all",
  q: "",
  week: "all",
  includeArchived: false,
};

export type WorkspaceRun = Pick<ContentRun, "id" | "week_start" | "status">;

export type WorkspaceSummaryCounts = {
  /** Posts that are neither published nor archived. */
  active: number;
  total: number;
  byStatus: Record<ContentUxStatus, number>;
};

export type WorkspaceActionKey =
  | "approve_idea"
  | "approve_creative"
  | "request_changes"
  | "authorize_publication"
  | "retry"
  | "archive";

const TYPE_FILTERS: WorkspaceTypeFilter[] = ["all", "image", "video", "carousel"];

export function isWorkspaceUatPost(post: Pick<Post, "concept">): boolean {
  return isLiveUatConcept(post.concept);
}

export function isPostArchived(post: Post): boolean {
  return Boolean((post as Post & { archived_at?: string | null }).archived_at);
}

export function isWorkspaceStatusFilter(
  value: string | null | undefined
): value is WorkspaceStatusFilter {
  return (
    value === "active" ||
    value === "all" ||
    CONTENT_UX_STATUS_ORDER.includes(value as ContentUxStatus)
  );
}

export function isWorkspaceTypeFilter(
  value: string | null | undefined
): value is WorkspaceTypeFilter {
  return TYPE_FILTERS.includes(value as WorkspaceTypeFilter);
}

/** Parse URLSearchParams-like input; unknown values fall back to defaults. */
export function parseWorkspaceFilters(
  params: URLSearchParams | Record<string, string | undefined>
): WorkspaceFilters {
  const get = (key: string): string | undefined => {
    if (params instanceof URLSearchParams) {
      return params.get(key) ?? undefined;
    }
    return params[key];
  };

  const status = get("status")?.trim().toLowerCase();
  const type = get("type")?.trim().toLowerCase();
  const week = get("week")?.trim();
  const includeArchived = get("includeArchived")?.trim().toLowerCase();

  return {
    status: isWorkspaceStatusFilter(status)
      ? status
      : DEFAULT_WORKSPACE_FILTERS.status,
    type: isWorkspaceTypeFilter(type) ? type : DEFAULT_WORKSPACE_FILTERS.type,
    q: get("q")?.trim() ?? "",
    week: week && /^\d{4}-\d{2}-\d{2}$/.test(week) ? week : "all",
    includeArchived: includeArchived === "true" || includeArchived === "1",
  };
}

export function normalizeContentType(contentType: string | null | undefined) {
  return (contentType ?? "").trim().toLowerCase();
}

/** Run week_start when linked, else Monday of created_at. */
export function getPostWeekStart(
  post: Post,
  runs: WorkspaceRun[] = []
): string | null {
  if (post.run_id) {
    const run = runs.find((candidate) => candidate.id === post.run_id);
    if (run) {
      return run.week_start;
    }
  }

  const created = new Date(post.created_at);
  if (Number.isNaN(created.getTime())) {
    return null;
  }
  return format(startOfWeek(created, { weekStartsOn: 1 }), "yyyy-MM-dd");
}

export function matchesSearch(post: Post, query: string): boolean {
  const needle = query.trim().toLowerCase();
  if (!needle) {
    return true;
  }

  const haystack = [
    post.concept,
    post.caption,
    post.platform,
    post.content_type,
    post.content_category,
    post.hashtags?.join(" "),
  ]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();

  return haystack.includes(needle);
}

/** Remove Live UAT posts and (unless requested) archived posts. */
export function selectWorkspaceBaseline(
  posts: Post[],
  options: { includeArchived?: boolean } = {}
): Post[] {
  return posts.filter((post) => {
    if (isWorkspaceUatPost(post) || post.pipeline_stage === "live_uat") {
      return false;
    }
    if (!options.includeArchived && isPostArchived(post)) {
      return false;
    }
    return true;
  });
}

export function filterWorkspacePosts(
  posts: Post[],
  filters: Partial<WorkspaceFilters> = {},
  runs: WorkspaceRun[] = []
): Post[] {
  const merged = { ...DEFAULT_WORKSPACE_FILTERS, ...filters };
  // Explicitly asking for archived content implies including it.
  const includeArchived =
    merged.includeArchived || merged.status === "archived";

  return selectWorkspaceBaseline(posts, { includeArchived }).filter((post) => {
    const status = deriveContentUxStatus(post).status;

    if (merged.status === "active") {
      if (!isActiveWorkspaceStatus(status)) {
        return false;
      }
    } else if (merged.status === "all") {
      if (status === "archived" && !includeArchived) {
        return false;
      }
    } else if (status !== merged.status) {
      return false;
    }

    if (
      merged.type !== "all" &&
      normalizeContentType(post.content_type) !== merged.type
    ) {
      return false;
    }

    if (merged.week !== "all" && getPostWeekStart(post, runs) !== merged.week) {
      return false;
    }

    return matchesSearch(post, merged.q);
  });
}

export function emptyStatusCounts(): Record<ContentUxStatus, number> {
  return Object.fromEntries(
    CONTENT_UX_STATUS_ORDER.map((status) => [status, 0])
  ) as Record<ContentUxStatus, number>;
}

export function buildWorkspaceSummary(
  posts: Post[],
  options: { includeArchived?: boolean } = {}
): WorkspaceSummaryCounts {
  const byStatus = emptyStatusCounts();
  let active = 0;
  let total = 0;

  for (const post of selectWorkspaceBaseline(posts, options)) {
    const status = deriveContentUxStatus(post).status;
    byStatus[status] += 1;
    total += 1;
    if (isActiveWorkspaceStatus(status)) {
      active += 1;
    }
  }

  return { active, total, byStatus };
}

/** Distinct run weeks (newest first) for the optional week filter. */
export function listWorkspaceWeeks(runs: WorkspaceRun[]): string[] {
  return Array.from(new Set(runs.map((run) => run.week_start))).sort((a, b) =>
    b.localeCompare(a)
  );
}

/** Newest-first ordering; posts needing attention float up within the active view. */
export function sortWorkspacePosts(posts: Post[]): Post[] {
  const priority: Partial<Record<ContentUxStatus, number>> = {
    needs_attention: 0,
    ready_for_review: 1,
    ideas: 2,
    changes_requested: 3,
    approved: 4,
  };

  return [...posts].sort((a, b) => {
    const pa = priority[deriveContentUxStatus(a).status] ?? 9;
    const pb = priority[deriveContentUxStatus(b).status] ?? 9;
    if (pa !== pb) {
      return pa - pb;
    }
    return b.created_at.localeCompare(a.created_at);
  });
}

/** Short display headline: first line of concept, else caption. */
export function getPostHeadline(
  post: Pick<Post, "concept" | "caption">,
  maxLength = 90
): string {
  const source = [post.concept, post.caption]
    .map((value) => value?.trim())
    .find((value): value is string => Boolean(value));

  if (!source) {
    return "Untitled content";
  }

  const firstLine = source.split(/\r?\n/).find((line) => line.trim()) ?? source;
  const clean = firstLine.replace(/^[#*\-\s]+/, "").trim() || firstLine.trim();
  if (clean.length <= maxLength) {
    return clean;
  }
  return `${clean.slice(0, maxLength - 1).trimEnd()}…`;
}

/** Most relevant date for a post: published > scheduled > created. */
export function getPrimaryDate(
  post: Post
): { label: "Published" | "Scheduled" | "Created"; iso: string } {
  if (post.published_at) {
    return { label: "Published", iso: post.published_at };
  }
  if (post.scheduled_at) {
    return { label: "Scheduled", iso: post.scheduled_at };
  }
  return { label: "Created", iso: post.created_at };
}

/** Actions available for a post given its derived status and the viewer's role. */
export function getAvailableActions(
  post: Post,
  options: { canAuthorize: boolean }
): WorkspaceActionKey[] {
  const status = deriveContentUxStatus(post).status;
  const actions: WorkspaceActionKey[] = [];

  if (status === "ideas") {
    actions.push("approve_idea");
  }

  if (status === "ready_for_review") {
    actions.push("approve_creative", "request_changes");
  }

  if (status === "approved") {
    if (options.canAuthorize) {
      actions.push("authorize_publication");
    }
    actions.push("request_changes");
  }

  if (status === "needs_attention" && isRetryableProductionPost(post)) {
    actions.push("retry");
  }

  if (status !== "archived") {
    actions.push("archive");
  }

  return actions;
}

export const WORKSPACE_ACTION_LABELS: Record<WorkspaceActionKey, string> = {
  approve_idea: "Approve idea",
  approve_creative: "Approve creative",
  request_changes: "Request changes",
  authorize_publication: "Authorize publication",
  retry: "Retry",
  archive: "Archive",
};

/** Primary (non-archive) next action label for card display. */
export function getNextActionLabel(
  post: Post,
  options: { canAuthorize: boolean }
): string | null {
  const status = deriveContentUxStatus(post).status;
  const primary = getAvailableActions(post, options).find(
    (action) => action !== "archive" && action !== "request_changes"
  );
  if (primary) {
    return WORKSPACE_ACTION_LABELS[primary];
  }

  if (status === "approved" && !options.canAuthorize) {
    return "Awaiting approver";
  }
  if (status === "changes_requested") {
    return "Revision in progress";
  }
  if (status === "waiting" || status === "generating") {
    return "Production in progress";
  }
  if (status === "scheduled") {
    return "Scheduled to publish";
  }
  return null;
}
