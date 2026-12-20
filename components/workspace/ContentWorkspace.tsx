"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { AlertTriangle, Plus, RefreshCw } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";

import {
  ContentCard,
  type WorkspaceProductPhotoSummary,
  type WorkspacePromotionSummary,
} from "@/components/workspace/ContentCard";
import {
  ContentDetailDrawer,
  type WorkspaceActionPayload,
} from "@/components/workspace/ContentDetailDrawer";
import { WorkspaceFilters } from "@/components/workspace/WorkspaceFilters";
import { WorkspaceSummary } from "@/components/workspace/WorkspaceSummary";
import { Button } from "@/components/ui/button";
import type { WorkspaceCapabilities } from "@/lib/content/capabilities";
import { DEFAULT_WORKSPACE_CAPABILITIES } from "@/lib/content/capabilities";
import { deriveContentUxStatus } from "@/lib/content/status";
import {
  DEFAULT_WORKSPACE_FILTERS,
  WORKSPACE_ACTIVE_SECTION_ORDER,
  buildWorkspaceSummary,
  filterWorkspacePosts,
  groupPostsByStatus,
  includeSelectedWorkspacePost,
  listWorkspaceWeeks,
  postHasCreativeMedia,
  resolveDefaultWorkspaceWeek,
  sortWorkspacePosts,
  type WorkspaceActionKey,
  type WorkspaceFilters as Filters,
  type WorkspaceRun,
  type WorkspaceViewMode,
} from "@/lib/content/workspace";
import { useCampaignGeneration } from "@/lib/hooks/use-campaign-generation";
import type {
  PostPhotoReadiness,
  WorkspacePhotoLibraryStats,
} from "@/lib/products/photo-readiness";
import type { Post } from "@/lib/supabase/types";
import {
  CONTENT_UX_STATUS_ORDER,
  type ContentUxStatus,
} from "@/lib/content/status";
import {
  CampaignProgressPanel,
  type ScopedCampaignSummary,
} from "@/components/workspace/CampaignProgressPanel";

type ContentWorkspaceProps = {
  companySlug: string;
  initialPosts: Post[];
  initialContentRuns: WorkspaceRun[];
  initialFilters?: Filters;
  initialView?: WorkspaceViewMode;
  initialSelectedPostId?: string | null;
  demoMode?: boolean;
  /** Final approver (approver role): may approve creative (Gate 2) and authorize publication. */
  canAuthorize: boolean;
  /** Server-resolved capability flags — required for hydration-safe actions. */
  capabilities?: WorkspaceCapabilities;
  /** Preferred default week (e.g. active controlled UAT campaign week). */
  defaultPreferredWeek?: string;
  /** Lightweight display metadata for already-linked product photos & promotions. */
  initialProductPhotosById?: Record<string, WorkspaceProductPhotoSummary>;
  initialPhotoReadinessByPostId?: Record<string, PostPhotoReadiness>;
  initialPhotoLibraryStats?: WorkspacePhotoLibraryStats | null;
  initialPromotionsById?: Record<string, WorkspacePromotionSummary>;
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

const STATUS_SECTION_LABELS: Record<ContentUxStatus, string> = {
  ideas: "Idea",
  waiting: "Queued",
  generating: "In production",
  ready_for_review: "Ready for review",
  needs_attention: "Failed",
  changes_requested: "Changes requested",
  approved: "Approved",
  scheduled: "Scheduled",
  published: "Published",
  rejected: "Rejected",
  archived: "Archived",
};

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
    case "reject_idea":
      return {
        url: `${base}/reject`,
        body: {
          gate: "gate1",
          reasons: payload?.reasons ?? [],
          freeText: payload?.feedback ?? "",
        },
        failure: "Failed to reject idea.",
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
      return {
        url: `${base}/retry-production`,
        body: payload?.artworkHeadline
          ? { artworkHeadline: payload.artworkHeadline }
          : undefined,
        failure: "Failed to retry.",
      };
    case "resume_production":
      return {
        url: `${base}/resume-production`,
        failure: "Failed to resume production.",
      };
    case "archive":
      return { url: `${base}/archive`, failure: "Failed to archive." };
    default:
      return null;
  }
}

function filtersToSearch(
  filters: Filters,
  view: WorkspaceViewMode,
  selectedPostId?: string | null
): string {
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
  params.set("week", filters.week);
  if (filters.includeArchived) {
    params.set("includeArchived", "true");
  }
  if (view === "list") {
    params.set("view", "list");
  }
  if (selectedPostId) {
    params.set("postId", selectedPostId);
  }
  return params.toString();
}

export function ContentWorkspace({
  companySlug,
  initialPosts,
  initialContentRuns,
  initialFilters = DEFAULT_WORKSPACE_FILTERS,
  initialView = "grid",
  initialSelectedPostId = null,
  demoMode = false,
  canAuthorize,
  capabilities: initialCapabilities = DEFAULT_WORKSPACE_CAPABILITIES,
  defaultPreferredWeek,
  initialProductPhotosById = {},
  initialPhotoReadinessByPostId = {},
  initialPhotoLibraryStats = null,
  initialPromotionsById = {},
  previewMode = false,
}: ContentWorkspaceProps) {
  const router = useRouter();
  const [posts, setPosts] = useState<Post[]>(initialPosts);
  const [contentRuns, setContentRuns] =
    useState<WorkspaceRun[]>(initialContentRuns);
  const [productPhotosById, setProductPhotosById] = useState<
    Record<string, WorkspaceProductPhotoSummary>
  >(initialProductPhotosById);
  const [photoReadinessByPostId, setPhotoReadinessByPostId] = useState<
    Record<string, PostPhotoReadiness>
  >(initialPhotoReadinessByPostId);
  const [photoLibraryStats, setPhotoLibraryStats] =
    useState<WorkspacePhotoLibraryStats | null>(initialPhotoLibraryStats);
  const [promotionsById, setPromotionsById] = useState<
    Record<string, WorkspacePromotionSummary>
  >(initialPromotionsById);
  const [capabilities, setCapabilities] =
    useState<WorkspaceCapabilities>(initialCapabilities);
  const [filters, setFilters] = useState<Filters>(initialFilters);
  const [view, setView] = useState<WorkspaceViewMode>(initialView);
  const [selectedId, setSelectedId] = useState<string | null>(
    initialSelectedPostId
  );
  const [openFeedbackOnSelect, setOpenFeedbackOnSelect] = useState(false);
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
        capabilities?: WorkspaceCapabilities;
        productPhotosById?: Record<string, WorkspaceProductPhotoSummary>;
        photoReadinessByPostId?: Record<string, PostPhotoReadiness>;
        photoLibraryStats?: WorkspacePhotoLibraryStats;
        promotionsById?: Record<string, WorkspacePromotionSummary>;
      }>;

      if (!response.ok || payload.error || !payload.data) {
        setRefreshError(payload.error ?? "Content could not be loaded.");
        return;
      }

      setPosts(payload.data.posts);
      setContentRuns(payload.data.contentRuns);
      if (payload.data.capabilities) {
        setCapabilities(payload.data.capabilities);
      }
      if (payload.data.productPhotosById) {
        setProductPhotosById(payload.data.productPhotosById);
      }
      if (payload.data.photoReadinessByPostId) {
        setPhotoReadinessByPostId(payload.data.photoReadinessByPostId);
      }
      if (payload.data.photoLibraryStats) {
        setPhotoLibraryStats(payload.data.photoLibraryStats);
      }
      if (payload.data.promotionsById) {
        setPromotionsById(payload.data.promotionsById);
      }
    } catch {
      setRefreshError("Content could not be loaded.");
    } finally {
      refreshInFlight.current = false;
      setIsRefreshing(false);
    }
  }, [companySlug, previewMode]);

  const handleLinkProductPhoto = useCallback(
    async (post: Post, productPhotoId?: string) => {
      setBusyId(post.id);
      try {
        const res = await fetch(`/api/posts/${post.id}/link-product-photo`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(productPhotoId ? { photoId: productPhotoId } : {}),
        });
        const payload = (await res.json()) as ApiPayload<{
          post: Post;
          productPhoto: WorkspaceProductPhotoSummary;
          message?: string;
        }>;
        if (!res.ok || payload.error || !payload.data) {
          toast.error(payload.error ?? "Failed to link product photograph.");
          return;
        }
        const { post: updatedPost, productPhoto, message } = payload.data;
        setPosts((prev) =>
          prev.map((item) => (item.id === updatedPost.id ? updatedPost : item))
        );
        if (productPhoto) {
          setProductPhotosById((prev) => ({
            ...prev,
            [productPhoto.id]: productPhoto,
          }));
        }
        setPhotoReadinessByPostId((prev) => {
          const next = { ...prev };
          delete next[updatedPost.id];
          return next;
        });
        toast.success(
          message ??
            "Product photograph linked without regenerating the concept."
        );
      } catch {
        toast.error("Failed to link product photograph.");
      } finally {
        setBusyId(null);
      }
    },
    []
  );

  useEffect(() => {
    const onRefresh = () => {
      void refresh();
    };
    window.addEventListener("tropiad:workspace-refresh", onRefresh);
    return () => {
      window.removeEventListener("tropiad:workspace-refresh", onRefresh);
    };
  }, [refresh]);

  const {
    starting: creatingCampaign,
    progress: campaignProgress,
    startCampaign,
    inspectCampaign,
    dismissProgress,
    authorizeIdeationRetry,
    authorizeResearchRetry,
    retryBusy,
    clientResuming,
    connectionDegraded,
    connectionMessage,
  } = useCampaignGeneration(companySlug, {
    onCampaignStarted: async (next) => {
      setContentRuns((current) => {
        const existingIndex = current.findIndex((r) => r.id === next.runId);
        if (existingIndex >= 0) {
          const updated = [...current];
          updated[existingIndex] = {
            ...updated[existingIndex],
            status: next.status,
          };
          return updated;
        }
        return [
          {
            id: next.runId,
            week_start: next.weekStart,
            status: next.status,
          },
          ...current,
        ];
      });
      setFilters((current) => {
        // Keep an explicit all-weeks view, including standalone advertisements.
        // Mount recovery still scopes a campaign-week view to the current start week.
        if (current.week === "all") {
          return current;
        }
        // An operator who opened another awaiting week must stay on that campaign.
        if (current.week !== next.weekStart) {
          return current;
        }
        return {
          ...current,
          week: next.weekStart,
          includeArchived: false,
        };
      });
      await refresh();
    },
    onIdeasReady: async () => {
      await refresh();
      if (defaultPreferredWeek && !initialSelectedPostId) {
        setFilters((current) => {
          // Keep an explicitly selected older campaign week in view.
          if (
            current.week !== "all" &&
            current.week !== defaultPreferredWeek
          ) {
            return current;
          }
          return {
            ...current,
            week: defaultPreferredWeek,
            includeArchived: false,
          };
        });
      }
    },
    enabled: !previewMode && !demoMode,
  });

  const currentWeekRun =
    contentRuns.find((run) => run.week_start === defaultPreferredWeek) ?? null;
  const isCampaignActive =
    creatingCampaign ||
    clientResuming ||
    Boolean(campaignProgress && !campaignProgress.terminal);

  useEffect(() => {
    if (previewMode || demoMode) return;
    if (filters.week === "all") return;
    const selectedRun = contentRuns.find(
      (run) => run.week_start === filters.week
    );
    const selectedRunId = selectedRun?.id ?? null;
    if ((campaignProgress?.runId ?? null) === selectedRunId) return;
    void inspectCampaign(selectedRunId).catch(() => {
      // Progress inspection is read-only and must not start generation.
    });
  }, [
    campaignProgress?.runId,
    contentRuns,
    demoMode,
    filters.week,
    inspectCampaign,
    previewMode,
  ]);

  const scopedCampaignSummary = useMemo<ScopedCampaignSummary | undefined>(() => {
    if (!campaignProgress) return undefined;
    const runPosts = posts.filter((p) => p.run_id === campaignProgress.runId);
    let ideasCount = 0;
    let readyForReviewCount = 0;
    let imageCount = 0;
    let carouselCount = 0;
    let videoCount = 0;
    for (const p of runPosts) {
      const ux = deriveContentUxStatus(p).status;
      if (ux === "ideas") ideasCount += 1;
      if (ux === "ready_for_review") readyForReviewCount += 1;
      const t = p.content_type.trim().toLowerCase();
      if (t === "carousel") carouselCount += 1;
      else if (t === "video") videoCount += 1;
      else imageCount += 1;
    }
    return {
      ideasCount,
      readyForReviewCount,
      totalCount: runPosts.length,
      imageCount,
      carouselCount,
      videoCount,
    };
  }, [campaignProgress, posts]);

  const showCampaignBanner = useMemo(() => {
    if (!campaignProgress) return false;
    if (filters.week === "all") return true;
    const runWeek = contentRuns.find(
      (run) => run.id === campaignProgress.runId
    )?.week_start;
    return !runWeek || runWeek === filters.week;
  }, [campaignProgress, contentRuns, filters.week]);

  const reviewCampaignIdeas = useCallback(
    (runId: string) => {
      const runPosts = posts.filter((p) => p.run_id === runId);
      const hasIdeas = runPosts.some(
        (p) => deriveContentUxStatus(p).status === "ideas"
      );
      const hasReadyForReview = runPosts.some(
        (p) => deriveContentUxStatus(p).status === "ready_for_review"
      );
      const targetStatus = hasIdeas
        ? "ideas"
        : hasReadyForReview
          ? "ready_for_review"
          : "active";
      setFilters((current) => ({
        ...current,
        status: targetStatus,
        week:
          contentRuns.find((run) => run.id === runId)?.week_start ??
          defaultPreferredWeek ??
          current.week,
        includeArchived: false,
      }));
      void refresh();
    },
    [contentRuns, defaultPreferredWeek, posts, refresh]
  );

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

  // Sync deep-linked ?postId=... when navigating to the workspace with a target post.
  useEffect(() => {
    if (initialSelectedPostId) {
      setSelectedId(initialSelectedPostId);
    }
  }, [initialSelectedPostId]);

  // Keep the URL shareable without a server round-trip.
  useEffect(() => {
    const search = filtersToSearch(filters, view, selectedId);
    const next = `${window.location.pathname}${search ? `?${search}` : ""}`;
    window.history.replaceState(null, "", next);
  }, [filters, view, selectedId]);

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
    () =>
      buildWorkspaceSummary(posts, {
        includeArchived: showArchived,
        showControlledUat: capabilities.showControlledUat,
        filters,
        runs: contentRuns,
      }),
    [posts, showArchived, capabilities.showControlledUat, filters, contentRuns]
  );
  const weeks = useMemo(() => listWorkspaceWeeks(contentRuns), [contentRuns]);
  const visiblePosts = useMemo(
    () =>
      includeSelectedWorkspacePost(
        sortWorkspacePosts(
          filterWorkspacePosts(posts, filters, contentRuns, capabilities),
          { prioritizeRunId: campaignProgress?.runId ?? null }
        ),
        posts,
        selectedId
      ),
    [posts, filters, contentRuns, capabilities, campaignProgress?.runId, selectedId]
  );
  const statusSections = useMemo(() => {
    const grouped = groupPostsByStatus(visiblePosts);
    const order =
      filters.status === "active"
        ? WORKSPACE_ACTIVE_SECTION_ORDER
        : CONTENT_UX_STATUS_ORDER;
    return order
      .map((status) => ({
        status,
        posts: grouped[status] ?? [],
      }))
      .filter((section) => section.posts.length > 0);
  }, [visiblePosts, filters.status]);

  const selectedPost = useMemo(
    () => posts.find((post) => post.id === selectedId) ?? null,
    [posts, selectedId]
  );

  const defaultWeek = useMemo(
    () =>
      resolveDefaultWorkspaceWeek(contentRuns, defaultPreferredWeek, {
        showControlledUat: capabilities.showControlledUat,
      }),
    [capabilities.showControlledUat, contentRuns, defaultPreferredWeek]
  );
  const hasActiveFilters =
    filters.status !== DEFAULT_WORKSPACE_FILTERS.status ||
    filters.type !== "all" ||
    filters.week !== defaultWeek ||
    filters.includeArchived ||
    Boolean(filters.q.trim());

  const handleAction = useCallback(
    async (
      post: Post,
      action: WorkspaceActionKey,
      payload?: WorkspaceActionPayload
    ): Promise<boolean> => {
      if (action === "edit_creative") {
        router.push(
          `/dashboard/${companySlug}/creative/from-post/${post.id}`
        );
        return true;
      }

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
    [companySlug, refresh, router]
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

      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <h2 className="text-xl font-semibold text-foreground">
            Content Workspace
          </h2>
          <p className="text-sm text-muted-foreground">
            Manage, review and approve your marketing content.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            size="sm"
            disabled={
              Boolean(currentWeekRun) ||
              isCampaignActive ||
              demoMode ||
              previewMode
            }
            onClick={() => {
              if (!previewMode && !currentWeekRun) void startCampaign();
            }}
            title={
              previewMode
                ? "Preview fixture — campaign generation is disabled here"
                : demoMode
                  ? "Campaign generation is paused in demo mode"
                  : currentWeekRun
                    ? "A campaign already exists for the current campaign week"
                    : isCampaignActive
                      ? "The current campaign is actively processing"
                      : "Start this week’s content generation run"
            }
          >
            <Plus className="h-4 w-4" aria-hidden />
            {creatingCampaign
              ? "Starting campaign…"
              : currentWeekRun
                ? "Current week campaign exists"
                : isCampaignActive
                  ? "Campaign processing…"
                  : "Generate campaign"}
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={isRefreshing || previewMode}
            onClick={() => void refresh()}
          >
            <RefreshCw
              className={isRefreshing ? "animate-spin" : undefined}
              aria-hidden
            />
            Refresh
          </Button>
        </div>
      </div>

      <WorkspaceSummary
        summary={summary}
        value={filters.status}
        onChange={(status) => patchFilters({ status })}
      />

      {photoLibraryStats && photoLibraryStats.activeConfirmedPhotoCount === 0 ? (
        <div
          role="status"
          className="flex flex-col gap-2.5 rounded-xl border border-amber-300/70 bg-amber-50/90 px-4 py-3 text-amber-950 sm:flex-row sm:items-center sm:justify-between dark:border-amber-800/70 dark:bg-amber-950/35 dark:text-amber-100"
        >
          <div className="flex items-start gap-2.5">
            <AlertTriangle
              className="mt-0.5 h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400"
              aria-hidden
            />
            <div className="space-y-0.5 text-sm">
              <p className="font-medium">
                No confirmed active product photographs are available for campaign generation.
              </p>
              <p className="text-xs text-amber-900/85 dark:text-amber-200/85">
                {photoLibraryStats.confirmedInactivePhotoCount > 0
                  ? `${photoLibraryStats.confirmedInactivePhotoCount} confirmed inactive`
                  : "0 confirmed active"}
                {photoLibraryStats.awaitingConfirmationPhotoCount > 0
                  ? ` · ${photoLibraryStats.awaitingConfirmationPhotoCount} awaiting SKU confirmation`
                  : ""}
                {photoLibraryStats.unmatchedPhotoCount > 0
                  ? ` · ${photoLibraryStats.unmatchedPhotoCount} unmatched`
                  : ""}
                . Confirm and activate product photographs so regular weekly campaigns and overstock ads can feature authentic products.
              </p>
            </div>
          </div>
          <Button
            asChild
            size="sm"
            variant="outline"
            className="shrink-0 border-amber-400/70 bg-white/80 text-amber-950 hover:bg-white dark:border-amber-700 dark:bg-amber-950/60 dark:text-amber-100"
          >
            <Link href={`/dashboard/${companySlug}/overstock?tab=photos`}>
              Review Product Photos
            </Link>
          </Button>
        </div>
      ) : null}

      {showCampaignBanner && campaignProgress ? (
        <CampaignProgressPanel
          progress={campaignProgress}
          companySlug={companySlug}
          availableRuns={contentRuns}
          scopedSummary={scopedCampaignSummary}
          onDismiss={dismissProgress}
          onAuthorizeIdeationRetry={authorizeIdeationRetry}
          onAuthorizeResearchRetry={authorizeResearchRetry}
          onReviewIdeas={reviewCampaignIdeas}
          retryBusy={retryBusy}
          clientResuming={clientResuming}
          connectionDegraded={connectionDegraded}
          connectionMessage={connectionMessage}
        />
      ) : null}

      <WorkspaceFilters
        filters={filters}
        weeks={weeks}
        currentWeek={defaultPreferredWeek}
        view={view}
        summary={summary}
        onChange={patchFilters}
        onViewChange={setView}
        onClear={() =>
          setFilters({
            ...DEFAULT_WORKSPACE_FILTERS,
            week: defaultWeek,
          })
        }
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
              : isCampaignActive
                ? "Campaign generation is in progress."
                : "No active campaign content yet."}
          </p>
          <p className="mt-1 text-sm text-muted-foreground">
            {hasActiveFilters
              ? "Try a different status, type, or search. Enable Show archived to view published, rejected, or archived content."
              : isCampaignActive
                ? "Live stage progress is shown in the campaign panel above. New concepts will appear here automatically once ready."
                : "Click Generate campaign to start a new weekly campaign with fresh marketing concepts."}
          </p>
          {hasActiveFilters ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="mt-4"
              onClick={() =>
                setFilters({
                  ...DEFAULT_WORKSPACE_FILTERS,
                  week: defaultWeek,
                })
              }
            >
              Clear filters
            </Button>
          ) : !isCampaignActive ? (
            <div className="mt-5 flex flex-wrap items-center justify-center gap-2">
              <Button
                type="button"
                size="sm"
                disabled={
                  Boolean(currentWeekRun) ||
                  isCampaignActive ||
                  demoMode ||
                  previewMode
                }
                onClick={() => {
                  if (!previewMode && !currentWeekRun) void startCampaign();
                }}
              >
                <Plus className="h-4 w-4" aria-hidden />
                {creatingCampaign ? "Starting campaign…" : "Generate campaign"}
              </Button>
            </div>
          ) : null}
        </div>
      ) : (
        <div className="space-y-6">
          {statusSections.map((section) => {
            const compact = section.posts.filter((post) => !postHasCreativeMedia(post));
            const media = section.posts.filter((post) => postHasCreativeMedia(post));
            const useList = view === "list";
            return (
              <section key={section.status} className="space-y-3">
                <h3 className="flex items-center gap-2 text-sm font-medium text-muted-foreground">
                  <span>{STATUS_SECTION_LABELS[section.status]}</span>
                  <span className="inline-flex min-w-[1.25rem] items-center justify-center rounded-full bg-muted px-1.5 py-0.5 text-xs font-medium text-muted-foreground tabular-nums">
                    {section.posts.length}
                  </span>
                </h3>
                {useList || compact.length > 0 ? (
                  <ul className="flex flex-col gap-3">
                    {(useList ? section.posts : compact).map((post) => {
                      const promoId = (post as Post & { promotion_id?: string | null }).promotion_id;
                      return (
                        <li key={post.id} className="min-w-0">
                          <ContentCard
                            post={post}
                            layout="compact"
                            sectionStatus={section.status}
                            canAuthorize={canAuthorize}
                            capabilities={capabilities}
                            productPhoto={
                              post.featured_product_id
                                ? (productPhotosById[post.featured_product_id] ?? null)
                                : null
                            }
                            photoReadiness={
                              photoReadinessByPostId[post.id] ?? null
                            }
                            promotion={
                              promoId ? (promotionsById[promoId] ?? null) : null
                            }
                            busy={busyId === post.id}
                            onOpen={(item, opts) => {
                              setOpenFeedbackOnSelect(Boolean(opts?.openFeedback));
                              setSelectedId(item.id);
                            }}
                            onAction={(item, action) =>
                              void handleAction(item, action)
                            }
                            onLinkPhoto={(item, photoId) =>
                              void handleLinkProductPhoto(item, photoId)
                            }
                          />
                        </li>
                      );
                    })}
                  </ul>
                ) : null}
                {!useList && media.length > 0 ? (
                  <ul className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
                    {media.map((post) => {
                      const promoId = (post as Post & { promotion_id?: string | null }).promotion_id;
                      return (
                        <li key={post.id} className="min-w-0">
                          <ContentCard
                            post={post}
                            layout="grid"
                            sectionStatus={section.status}
                            canAuthorize={canAuthorize}
                            capabilities={capabilities}
                            productPhoto={
                              post.featured_product_id
                                ? (productPhotosById[post.featured_product_id] ?? null)
                                : null
                            }
                            photoReadiness={
                              photoReadinessByPostId[post.id] ?? null
                            }
                            promotion={
                              promoId ? (promotionsById[promoId] ?? null) : null
                            }
                            busy={busyId === post.id}
                            onOpen={(item, opts) => {
                              setOpenFeedbackOnSelect(Boolean(opts?.openFeedback));
                              setSelectedId(item.id);
                            }}
                            onAction={(item, action) =>
                              void handleAction(item, action)
                            }
                            onLinkPhoto={(item, photoId) =>
                              void handleLinkProductPhoto(item, photoId)
                            }
                          />
                        </li>
                      );
                    })}
                  </ul>
                ) : null}
              </section>
            );
          })}
        </div>
      )}

      <ContentDetailDrawer
        post={selectedPost}
        open={selectedPost !== null}
        initialShowFeedback={openFeedbackOnSelect}
        productPhoto={
          selectedPost?.featured_product_id
            ? (productPhotosById[selectedPost.featured_product_id] ?? null)
            : null
        }
        photoReadiness={
          selectedPost ? (photoReadinessByPostId[selectedPost.id] ?? null) : null
        }
        promotion={(() => {
          const promoId = (
            selectedPost as (Post & { promotion_id?: string | null }) | null
          )?.promotion_id;
          return promoId ? (promotionsById[promoId] ?? null) : null;
        })()}
        canAuthorize={canAuthorize}
        capabilities={capabilities}
        demoMode={demoMode}
        busy={selectedPost !== null && busyId === selectedPost.id}
        onOpenChange={(open) => {
          if (!open) {
            setSelectedId(null);
            setOpenFeedbackOnSelect(false);
          }
        }}
        onAction={handleAction}
        onLinkPhoto={handleLinkProductPhoto}
      />
    </div>
  );
}
