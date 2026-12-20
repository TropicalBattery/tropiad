import { format, startOfWeek } from "date-fns";

import {
  DEFAULT_WORKSPACE_CAPABILITIES,
  type WorkspaceCapabilities,
} from "@/lib/content/capabilities";
import { isLiveUatConcept } from "@/lib/live-uat/isolation";
import type { ContentRun, Post } from "@/lib/supabase/types";

import { deriveCampaignTitle } from "./campaign-title";
import {
  planWorkspaceRecovery,
  shouldShowWorkspaceRetry,
} from "./recovery";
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

/**
 * Prefer the active campaign week when present in `runs`; otherwise pick the
 * newest visible campaign week. Never defaults to a 2099-* UAT week unless
 * `showControlledUat` is true or `preferredWeek` explicitly targets it.
 */
export function resolveDefaultWorkspaceWeek(
  runs: WorkspaceRun[],
  preferredWeek?: string | null,
  options: { showControlledUat?: boolean } = {}
): string {
  const showControlledUat = options.showControlledUat === true;
  const eligibleRuns = showControlledUat
    ? runs
    : runs.filter((run) => run.week_start < "2099-01-01");

  if (preferredWeek && /^\d{4}-\d{2}-\d{2}$/.test(preferredWeek)) {
    const targetPool =
      preferredWeek >= "2099-01-01" && showControlledUat ? runs : eligibleRuns;
    if (targetPool.some((run) => run.week_start === preferredWeek)) {
      return preferredWeek;
    }
  }
  const weeks = listWorkspaceWeeks(eligibleRuns);
  return weeks[0] ?? "all";
}

export type WorkspaceRun = Pick<ContentRun, "id" | "week_start" | "status">;

export type WorkspaceSummaryCounts = {
  /** Posts that are neither published nor archived. */
  active: number;
  total: number;
  byStatus: Record<ContentUxStatus, number>;
};

export type WorkspaceActionKey =
  | "approve_idea"
  | "reject_idea"
  | "approve_creative"
  | "request_changes"
  | "authorize_publication"
  | "retry"
  | "resume_production"
  | "archive"
  | "edit_creative";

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

/** Approval Center link that keeps the selected advertisement in scope. */
export function workspaceReviewHref(
  companySlug: string,
  postId: string,
  status?: WorkspaceStatusFilter
): string {
  return workspaceQueueHref(companySlug, { postId, status });
}

/** Approval Center list link that includes standalone advertisements. */
export function workspaceQueueHref(
  companySlug: string,
  options: {
    postId?: string | null;
    status?: WorkspaceStatusFilter;
  } = {}
): string {
  const params = new URLSearchParams({ week: "all" });
  if (options.status && options.status !== DEFAULT_WORKSPACE_FILTERS.status) {
    params.set("status", options.status);
  }
  if (options.postId) {
    params.set("postId", options.postId);
  }
  return `/dashboard/${companySlug}/approve?${params.toString()}`;
}

/** Keep an explicitly selected advertisement visible when a week filter would hide it. */
export function includeSelectedWorkspacePost(
  visible: Post[],
  posts: Post[],
  selectedPostId: string | null | undefined
): Post[] {
  if (!selectedPostId || visible.some((post) => post.id === selectedPostId)) {
    return visible;
  }
  const selected = posts.find((post) => post.id === selectedPostId);
  return selected ? [selected, ...visible] : visible;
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
  options: {
    includeArchived?: boolean;
    /** Resolved on the server and passed through — never infer from client env. */
    showControlledUat?: boolean;
  } = {}
): Post[] {
  const showControlledUat = options.showControlledUat === true;

  return posts.filter((post) => {
    if (isWorkspaceUatPost(post) || post.pipeline_stage === "live_uat") {
      if (!showControlledUat) {
        return false;
      }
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
  runs: WorkspaceRun[] = [],
  capabilities: WorkspaceCapabilities = DEFAULT_WORKSPACE_CAPABILITIES
): Post[] {
  const merged = { ...DEFAULT_WORKSPACE_FILTERS, ...filters };
  // Explicitly asking for archived content implies including it.
  const includeArchived =
    merged.includeArchived || merged.status === "archived";

  return selectWorkspaceBaseline(posts, {
    includeArchived,
    showControlledUat: capabilities.showControlledUat,
  }).filter((post) => {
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
  options: {
    includeArchived?: boolean;
    showControlledUat?: boolean;
    /** When set, counters reflect this scope (week/type/search) not the whole library. */
    filters?: Partial<WorkspaceFilters>;
    runs?: WorkspaceRun[];
  } = {}
): WorkspaceSummaryCounts {
  const byStatus = emptyStatusCounts();
  let active = 0;
  let total = 0;

  const scoped = options.filters
    ? filterWorkspacePosts(
        posts,
        {
          ...options.filters,
          // Count across statuses within the selected campaign/type/search scope.
          status: "all",
          includeArchived:
            options.filters.includeArchived ||
            options.filters.status === "archived",
        },
        options.runs ?? [],
        {
          ...DEFAULT_WORKSPACE_CAPABILITIES,
          showControlledUat:
            options.showControlledUat ??
            DEFAULT_WORKSPACE_CAPABILITIES.showControlledUat,
        }
      )
    : selectWorkspaceBaseline(posts, options);

  for (const post of scoped) {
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
export function sortWorkspacePosts(
  posts: Post[],
  options: { prioritizeRunId?: string | null } = {}
): Post[] {
  const priority: Partial<Record<ContentUxStatus, number>> = {
    needs_attention: 0,
    ready_for_review: 1,
    ideas: 2,
    changes_requested: 3,
    approved: 4,
  };
  const prioritizeRunId = options.prioritizeRunId ?? null;

  return [...posts].sort((a, b) => {
    if (prioritizeRunId) {
      const aMatch = a.run_id === prioritizeRunId ? 0 : 1;
      const bMatch = b.run_id === prioritizeRunId ? 0 : 1;
      if (aMatch !== bMatch) {
        return aMatch - bMatch;
      }
    }
    const pa = priority[deriveContentUxStatus(a).status] ?? 9;
    const pb = priority[deriveContentUxStatus(b).status] ?? 9;
    if (pa !== pb) {
      return pa - pb;
    }
    return b.created_at.localeCompare(a.created_at);
  });
}

/** Short customer-facing campaign title (not raw truncated briefs). */
export function getPostHeadline(
  post: Pick<Post, "concept" | "caption"> &
    Partial<Pick<Post, "content_type">>,
  maxLength = 64
): string {
  return deriveCampaignTitle(post, maxLength);
}

/** Status section order for the All active overview. */
export const WORKSPACE_ACTIVE_SECTION_ORDER: ContentUxStatus[] = [
  "needs_attention",
  "ideas",
  "waiting",
  "generating",
  "ready_for_review",
  "changes_requested",
  "approved",
  "scheduled",
];

export function groupPostsByStatus(
  posts: Post[]
): Partial<Record<ContentUxStatus, Post[]>> {
  const groups: Partial<Record<ContentUxStatus, Post[]>> = {};
  for (const post of posts) {
    const status = deriveContentUxStatus(post).status;
    if (!groups[status]) {
      groups[status] = [];
    }
    groups[status]!.push(post);
  }
  return groups;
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
  options: {
    /** Final approver (canFinalApprove): Gate 2 approve + authorize publication. */
    canAuthorize: boolean;
    capabilities?: WorkspaceCapabilities;
  }
): WorkspaceActionKey[] {
  const capabilities = options.capabilities ?? DEFAULT_WORKSPACE_CAPABILITIES;
  const status = deriveContentUxStatus(post).status;
  const actions: WorkspaceActionKey[] = [];

  if (status === "ideas") {
    actions.push("approve_idea", "reject_idea");
  }

  if (status === "ready_for_review") {
    if (options.canAuthorize) {
      actions.push("approve_creative");
    }
    actions.push("request_changes");
  }

  if (status === "approved") {
    // UAT-marked posts never offer publication authorization in Content Workspace.
    if (options.canAuthorize && !isWorkspaceUatPost(post)) {
      actions.push("authorize_publication");
    }
    actions.push("request_changes");
  }

  if (
    status === "needs_attention" &&
    shouldShowWorkspaceRetry(post, capabilities)
  ) {
    actions.push("retry");
  }

  const recovery = planWorkspaceRecovery(post, capabilities);
  // Resume production is strictly restricted to stalled waiting items — NEVER
  // offered when status is actively `generating`.
  if (recovery.action === "resume" && status === "waiting") {
    actions.push("resume_production");
  }

  if (
    post.content_type.trim().toLowerCase() === "image" &&
    Boolean(post.image_url) &&
    status !== "archived"
  ) {
    actions.push("edit_creative");
  }

  if (status !== "archived" && status !== "published") {
    actions.push("archive");
  }

  return actions;
}

export const WORKSPACE_ACTION_LABELS: Record<WorkspaceActionKey, string> = {
  approve_idea: "Approve idea",
  reject_idea: "Reject idea",
  approve_creative: "Approve creative",
  request_changes: "Request changes",
  authorize_publication: "Authorize publication",
  retry: "Retry production",
  resume_production: "Resume production",
  archive: "Archive",
  edit_creative: "Edit in Creative Center",
};

/** Prefer compact rows when there is no creative artwork to showcase. */
export function postHasCreativeMedia(post: Post): boolean {
  return Boolean(
    post.image_url || post.branded_video_url || post.video_url
  );
}

/** Primary (non-archive) next action label for card display. */
export function getNextActionLabel(
  post: Post,
  options: {
    canAuthorize: boolean;
    capabilities?: WorkspaceCapabilities;
  }
): string | null {
  const status = deriveContentUxStatus(post).status;
  const primary = getAvailableActions(post, options).find(
    (action) =>
      action !== "archive" &&
      action !== "request_changes" &&
      action !== "reject_idea" &&
      action !== "edit_creative"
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
    return "View progress";
  }
  if (status === "ready_for_review") {
    return options.canAuthorize ? "Review content" : "Awaiting final approval";
  }
  if (status === "scheduled") {
    return "Scheduled to publish";
  }
  return null;
}
