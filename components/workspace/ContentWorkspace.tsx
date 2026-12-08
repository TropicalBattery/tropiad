"use client";

import { RefreshCw } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";

import { ContentCard } from "@/components/workspace/ContentCard";
import {
  ContentDetailDrawer,
  type WorkspaceActionPayload,
} from "@/components/workspace/ContentDetailDrawer";
import { WorkspaceFilters } from "@/components/workspace/WorkspaceFilters";
import { WorkspaceSummary } from "@/components/workspace/WorkspaceSummary";
import { Button } from "@/components/ui/button";
import { deriveContentUxStatus } from "@/lib/content/status";
import {
  DEFAULT_WORKSPACE_FILTERS,
  buildWorkspaceSummary,
  filterWorkspacePosts,
  listWorkspaceWeeks,
  sortWorkspacePosts,
  type WorkspaceActionKey,
  type WorkspaceFilters as Filters,
  type WorkspaceRun,
  type WorkspaceViewMode,
} from "@/lib/content/workspace";
import type { Post } from "@/lib/supabase/types";

type ContentWorkspaceProps = {
  companySlug: string;
  initialPosts: Post[];
  initialContentRuns: WorkspaceRun[];
  initialFilters?: Filters;
  initialView?: WorkspaceViewMode;
  demoMode?: boolean;
  /** Approver role: may authorize publication. */
  canAuthorize: boolean;
  /** Local fixture preview — skip network refresh/poll. */
  previewMode?: boolean;
};

type ApiPayload<T> = { data: T | null; error: string | null };

type ActionResult = {
  post?: Post;
  message?: string;
  publishError?: string;
};

const POLL_INTERVAL_MS = 25_000;

function actionRequest(
  post: Post,
  action: WorkspaceActionKey,
  payload?: WorkspaceActionPayload
): { url: string; body?: unknown; failure: string } | null {
  const base = `/api/posts/${post.id}`;
  switch (action) {
    case "approve_idea":
      return {
        url: `${base}/approve`,
        body: { gate: 1 },
        failure: "Failed to approve idea.",
      };
    case "approve_creative":
      return {
        url: `${base}/approve`,
        body: { gate: 2 },
        failure: "Failed to approve creative.",
      };
    case "request_changes":
      return {
        url: `${base}/edit`,
        body: { gate: 2, content: payload?.feedback ?? "" },
        failure: "Failed to request changes.",
      };
    case "authorize_publication":
      return {
        url: `${base}/authorize-publish`,
        body: { scheduleOnly: true },
        failure: "Failed to authorize publication.",
      };
    case "retry":
      return { url: `${base}/retry-production`, failure: "Failed to retry." };
    case "archive":
      return { url: `${base}/archive`, failure: "Failed to archive." };
    default:
      return null;
  }
}

function filtersToSearch(filters: Filters, view: WorkspaceViewMode): string {
  const params = new URLSearchParams();
  if (filters.status !== DEFAULT_WORKSPACE_FILTERS.status) {
    params.set("status", filters.status);
  }
  if (filters.type !== "all") {
    params.set("type", filters.type);
  }
  if (filters.q.trim()) {
    params.set("q", filters.q.trim());
  }
  if (filters.week !== "all") {
    params.set("week", filters.week);
  }
  if (filters.includeArchived) {
    params.set("includeArchived", "true");
  }
  if (view === "list") {
    params.set("view", "list");
  }
  return params.toString();
}

export function ContentWorkspace({
  companySlug,
  initialPosts,
  initialContentRuns,
  initialFilters = DEFAULT_WORKSPACE_FILTERS,
  initialView = "grid",
  demoMode = false,
  canAuthorize,
  previewMode = false,
}: ContentWorkspaceProps) {
  const [posts, setPosts] = useState<Post[]>(initialPosts);
  const [contentRuns, setContentRuns] =
    useState<WorkspaceRun[]>(initialContentRuns);
  const [filters, setFilters] = useState<Filters>(initialFilters);
  const [view, setView] = useState<WorkspaceViewMode>(initialView);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [refreshError, setRefreshError] = useState<string | null>(null);
  const refreshInFlight = useRef(false);
  const includeArchivedRef = useRef(filters.includeArchived);
  includeArchivedRef.current =
    filters.includeArchived || filters.status === "archived";

  const refresh = useCallback(async () => {
    if (previewMode) {
      return;
    }
    if (refreshInFlight.current) {
      return;
    }
    refreshInFlight.current = true;
    setIsRefreshing(true);
    setRefreshError(null);

    try {
      const query = includeArchivedRef.current ? "?includeArchived=true" : "";
      const response = await fetch(
        `/api/dashboard/${companySlug}/workspace${query}`,
        { method: "GET", cache: "no-store" }
      );
      const payload = (await response.json()) as ApiPayload<{
        posts: Post[];
        contentRuns: WorkspaceRun[];
      }>;

      if (!response.ok || payload.error || !payload.data) {
        setRefreshError(payload.error ?? "Content could not be loaded.");
        return;
      }

      setPosts(payload.data.posts);
      setContentRuns(payload.data.contentRuns);
    } catch {
      setRefreshError("Content could not be loaded.");
    } finally {
      refreshInFlight.current = false;
      setIsRefreshing(false);
    }
  }, [companySlug, previewMode]);

  // Archived posts are only fetched on demand.
  const showArchived = filters.includeArchived || filters.status === "archived";
  const firstRender = useRef(true);
  useEffect(() => {
    if (firstRender.current) {
      firstRender.current = false;
      return;
    }
    if (showArchived) {
      void refresh();
    }
  }, [showArchived, refresh]);

  // Keep the URL shareable without a server round-trip.
  useEffect(() => {
    const search = filtersToSearch(filters, view);
    const next = `${window.location.pathname}${search ? `?${search}` : ""}`;
    window.history.replaceState(null, "", next);
  }, [filters, view]);

  // Poll while media is being produced.
  const hasInFlightWork = useMemo(
    () =>
      posts.some((post) => {
        const status = deriveContentUxStatus(post).status;
        return status === "generating" || status === "waiting";
      }),
    [posts]
  );
  useEffect(() => {
    if (previewMode || !hasInFlightWork) {
      return;
    }
    const id = window.setInterval(() => {
      if (document.visibilityState !== "hidden") {
        void refresh();
      }
    }, POLL_INTERVAL_MS);
    return () => window.clearInterval(id);
  }, [hasInFlightWork, refresh, previewMode]);

  const summary = useMemo(
    () => buildWorkspaceSummary(posts, { includeArchived: showArchived }),
    [posts, showArchived]
  );
  const weeks = useMemo(() => listWorkspaceWeeks(contentRuns), [contentRuns]);
  const visiblePosts = useMemo(
    () => sortWorkspacePosts(filterWorkspacePosts(posts, filters, contentRuns)),
    [posts, filters, contentRuns]
  );
  const selectedPost = useMemo(
    () => posts.find((post) => post.id === selectedId) ?? null,
    [posts, selectedId]
  );

  const hasActiveFilters =
    filters.status !== DEFAULT_WORKSPACE_FILTERS.status ||
    filters.type !== "all" ||
    filters.week !== "all" ||
    filters.includeArchived ||
    Boolean(filters.q.trim());

  const handleAction = useCallback(
    async (
      post: Post,
      action: WorkspaceActionKey,
      payload?: WorkspaceActionPayload
    ): Promise<boolean> => {
      const request = actionRequest(post, action, payload);
      if (!request) {
        return false;
      }

      setBusyId(post.id);
      try {
        const response = await fetch(request.url, {
          method: "POST",
          headers: request.body ? { "Content-Type": "application/json" } : undefined,
          body: request.body ? JSON.stringify(request.body) : undefined,
        });
        const result = (await response.json().catch(() => null)) as
          | ApiPayload<ActionResult>
          | null;

        if (!response.ok || !result || result.error) {
          toast.error(result?.error ?? request.failure);
          return false;
        }

        // Only reflect the change once the server confirmed it.
        const updated = result.data?.post;
        if (updated) {
          setPosts((current) =>
            current.map((item) =>
              item.id === post.id ? { ...item, ...updated } : item
            )
          );
        }

        if (action === "archive") {
          setSelectedId(null);
        }

        if (result.data?.publishError) {
          toast.error(result.data.publishError);
        } else {
          toast.success(result.data?.message ?? "Done.");
        }

        void refresh();
        return true;
      } catch {
        toast.error(request.failure);
        return false;
      } finally {
        setBusyId(null);
      }
    },
    [refresh]
  );

  function patchFilters(patch: Partial<Filters>) {
    setFilters((current) => ({ ...current, ...patch }));
  }

  return (
    <div className="space-y-5">
      {demoMode ? (
        <div
          role="status"
          className="rounded-md border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-950 dark:border-amber-700 dark:bg-amber-950/40 dark:text-amber-100"
        >
          Demo mode is on — automated content runs, video polling, and social
          publishing are paused. You can still review and approve creatives.
        </div>
      ) : null}

      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 className="font-display text-xl font-semibold text-text-primary">
            Content Workspace
          </h2>
          <p className="text-sm text-text-muted">
            Review ideas and creatives, then approve, revise, or publish.
          </p>
        </div>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={isRefreshing}
          onClick={() => void refresh()}
        >
          <RefreshCw
            className={isRefreshing ? "animate-spin" : undefined}
            aria-hidden
          />
          Refresh
        </Button>
      </div>

      <WorkspaceSummary
        summary={summary}
        value={filters.status}
        onChange={(status) => patchFilters({ status })}
      />

      <WorkspaceFilters
        filters={filters}
        weeks={weeks}
        view={view}
        onChange={patchFilters}
        onViewChange={setView}
        onClear={() => setFilters(DEFAULT_WORKSPACE_FILTERS)}
        hasActiveFilters={hasActiveFilters}
      />

      {refreshError ? (
        <div
          role="alert"
          className="flex flex-col gap-2 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 sm:flex-row sm:items-center sm:justify-between dark:border-rose-900 dark:bg-rose-950/30"
        >
          <p className="text-sm text-rose-700 dark:text-rose-300">
            {refreshError}
          </p>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => void refresh()}
          >
            Try again
          </Button>
        </div>
      ) : null}

      {visiblePosts.length === 0 ? (
        <div className="surface-card border-dashed px-6 py-16 text-center">
          <p className="font-display text-lg font-semibold text-text-primary">
            {hasActiveFilters
              ? "No content matches these filters."
              : "No active content yet."}
          </p>
          <p className="mt-1 text-sm text-text-muted">
            {hasActiveFilters
              ? "Try a different status, type, or search."
              : "New ideas and creatives will appear here as they are produced."}
          </p>
          {hasActiveFilters ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="mt-4"
              onClick={() => setFilters(DEFAULT_WORKSPACE_FILTERS)}
            >
              Clear filters
            </Button>
          ) : null}
        </div>
      ) : (
        <ul
          className={
            view === "grid"
              ? "grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4"
              : "flex flex-col gap-3"
          }
        >
          {visiblePosts.map((post) => (
            <li key={post.id} className="min-w-0">
              <ContentCard
                post={post}
                layout={view}
                canAuthorize={canAuthorize}
                busy={busyId === post.id}
                onOpen={(item) => setSelectedId(item.id)}
                onAction={(item, action) => void handleAction(item, action)}
              />
            </li>
          ))}
        </ul>
      )}

      <ContentDetailDrawer
        post={selectedPost}
        open={selectedPost !== null}
        canAuthorize={canAuthorize}
        demoMode={demoMode}
        busy={selectedPost !== null && busyId === selectedPost.id}
        onOpenChange={(open) => {
          if (!open) {
            setSelectedId(null);
          }
        }}
        onAction={handleAction}
      />
    </div>
  );
}
