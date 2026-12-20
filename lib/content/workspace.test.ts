import { describe, expect, it } from "vitest";

import {
  DEFAULT_WORKSPACE_FILTERS,
  buildWorkspaceSummary,
  filterWorkspacePosts,
  getAvailableActions,
  getNextActionLabel,
  getPostHeadline,
  getPostWeekStart,
  includeSelectedWorkspacePost,
  listWorkspaceWeeks,
  parseWorkspaceFilters,
  resolveDefaultWorkspaceWeek,
  selectWorkspaceBaseline,
  sortWorkspacePosts,
  workspaceQueueHref,
  workspaceReviewHref,
  type WorkspaceRun,
} from "@/lib/content/workspace";
import {
  filterVisibleContentRuns,
  isUatContentRun,
} from "@/lib/live-uat/isolation";
import { getJamaicaWeekStartIso } from "@/lib/utils/dashboard";
import type { Post } from "@/lib/supabase/types";

function makePost(overrides: Partial<Post> = {}): Post {
  return {
    id: "post-1",
    company_id: "company-1",
    platform: "instagram",
    content_type: "image",
    content_category: null,
    concept: "Battery promo",
    caption: null,
    hashtags: [],
    image_url: null,
    video_url: null,
    video_operation_id: null,
    branded_video_url: null,
    scheduled_at: null,
    suggested_time_tag: null,
    suggested_scheduled_at: null,
    published_at: null,
    zernio_post_id: null,
    run_id: null,
    gate1_status: "approved",
    gate2_status: "pending",
    gate1_reviewed_at: null,
    gate2_reviewed_at: null,
    edit_feedback: null,
    paperclip_job_id: null,
    pipeline_stage: "ready",
    error_message: null,
    visual_prompt: null,
    media_provider: null,
    media_generation_attempts: 0,
    impressions: null,
    reach: null,
    engagement: null,
    clicks: null,
    analytics_pulled_at: null,
    featured_product_id: null,
    voice_over_script: null,
    overstock_recommendation_id: null,
    created_at: "2026-12-09T10:00:00.000Z",
    updated_at: "2026-12-09T10:00:00.000Z",
    ...overrides,
  } as Post;
}

const runs: WorkspaceRun[] = [
  { id: "run-a", week_start: "2026-12-07", status: "complete" },
  { id: "run-b", week_start: "2026-11-30", status: "complete" },
];

const idea = makePost({
  id: "idea",
  gate1_status: "pending",
  pipeline_stage: "ideation",
  concept: "Summer jump-start special",
  run_id: "run-a",
});
const review = makePost({
  id: "review",
  content_type: "video",
  concept: "Brake fluid explainer",
  run_id: "run-b",
});
const published = makePost({
  id: "published",
  pipeline_stage: "published",
  concept: "Winter tips",
});
const archived = makePost({
  id: "archived",
  concept: "Old promo",
  archived_at: "2026-12-01T00:00:00.000Z",
});
const uat = makePost({
  id: "uat",
  concept: "__PHASE23_LIVE_UAT__ DOT4 Brake Fluid",
});
const uat2 = makePost({
  id: "uat2",
  concept: "__PHASE24_VAL_UAT__ validation",
});
const all = [idea, review, published, archived, uat, uat2];

describe("selectWorkspaceBaseline", () => {
  it("excludes UAT markers and archived by default", () => {
    const ids = selectWorkspaceBaseline(all).map((post) => post.id);
    expect(ids).toEqual(["idea", "review", "published"]);
  });

  it("includes archived on request but still excludes UAT", () => {
    const ids = selectWorkspaceBaseline(all, { includeArchived: true }).map(
      (post) => post.id
    );
    expect(ids).toEqual(["idea", "review", "published", "archived"]);
  });

  it("includes controlled UAT posts when the server flag is passed", () => {
    const ids = selectWorkspaceBaseline(all, {
      showControlledUat: true,
    }).map((post) => post.id);
    expect(ids).toEqual(["idea", "review", "published", "uat", "uat2"]);
  });
});

describe("filterWorkspacePosts", () => {
  it("defaults to all active content (no published, archived or UAT)", () => {
    const ids = filterWorkspacePosts(all, {}, runs).map((post) => post.id);
    expect(ids).toEqual(["idea", "review"]);
  });

  it("status=all keeps published but not archived", () => {
    const ids = filterWorkspacePosts(all, { status: "all" }, runs).map(
      (post) => post.id
    );
    expect(ids).toEqual(["idea", "review", "published"]);
  });

  it("filters by a specific status", () => {
    expect(
      filterWorkspacePosts(all, { status: "ideas" }, runs).map((p) => p.id)
    ).toEqual(["idea"]);
    expect(
      filterWorkspacePosts(all, { status: "published" }, runs).map((p) => p.id)
    ).toEqual(["published"]);
  });

  it("asking for archived status implies including archived", () => {
    expect(
      filterWorkspacePosts(all, { status: "archived" }, runs).map((p) => p.id)
    ).toEqual(["archived"]);
  });

  it("filters by type", () => {
    expect(
      filterWorkspacePosts(all, { type: "video" }, runs).map((p) => p.id)
    ).toEqual(["review"]);
  });

  it("searches concept, case-insensitively", () => {
    expect(
      filterWorkspacePosts(all, { q: "JUMP-start" }, runs).map((p) => p.id)
    ).toEqual(["idea"]);
  });

  it("filters by run week", () => {
    expect(
      filterWorkspacePosts(all, { week: "2026-11-30" }, runs).map((p) => p.id)
    ).toEqual(["review"]);
  });

  it("includes a standalone advertisement when week is all or its created week", () => {
    const standalone = makePost({
      id: "standalone",
      run_id: null,
      overstock_sku: "96MP805",
      created_at: "2026-12-14T16:00:00.000Z",
      gate1_status: "approved",
      gate2_status: "pending",
      pipeline_stage: "ready",
      image_url: "https://cdn.example/standalone.jpg",
    });
    expect(
      filterWorkspacePosts([standalone], { week: "all", status: "all" }, runs).map(
        (post) => post.id
      )
    ).toEqual(["standalone"]);
    expect(
      filterWorkspacePosts(
        [standalone],
        { week: "2026-12-14", status: "all" },
        runs
      ).map((post) => post.id)
    ).toEqual(["standalone"]);
    expect(
      filterWorkspacePosts(
        [standalone],
        { week: "2026-12-07", status: "all" },
        runs
      ).map((post) => post.id)
    ).toEqual([]);
    expect(
      includeSelectedWorkspacePost(
        [],
        [standalone],
        standalone.id
      ).map((post) => post.id)
    ).toEqual(["standalone"]);
  });

  it("builds review links that open the selected advertisement across campaign weeks", () => {
    expect(workspaceReviewHref("tropical-battery", "post-standalone")).toBe(
      "/dashboard/tropical-battery/approve?week=all&postId=post-standalone"
    );
    expect(
      workspaceReviewHref(
        "tropical-battery",
        "post-standalone",
        "ready_for_review"
      )
    ).toBe(
      "/dashboard/tropical-battery/approve?week=all&status=ready_for_review&postId=post-standalone"
    );
    expect(
      workspaceQueueHref("tropical-battery", { status: "ready_for_review" })
    ).toBe(
      "/dashboard/tropical-battery/approve?week=all&status=ready_for_review"
    );
  });
});

describe("getPostWeekStart", () => {
  it("uses the linked run week", () => {
    expect(getPostWeekStart(idea, runs)).toBe("2026-12-07");
  });

  it("falls back to the Monday of created_at", () => {
    expect(getPostWeekStart(makePost({ created_at: "2026-12-09T12:00:00Z" }), runs)).toBe(
      "2026-12-07"
    );
  });
});

describe("buildWorkspaceSummary", () => {
  it("counts by derived status and excludes UAT and archived", () => {
    const summary = buildWorkspaceSummary(all);
    expect(summary.total).toBe(3);
    expect(summary.active).toBe(2);
    expect(summary.byStatus.ideas).toBe(1);
    expect(summary.byStatus.ready_for_review).toBe(1);
    expect(summary.byStatus.published).toBe(1);
    expect(summary.byStatus.archived).toBe(0);
  });

  it("counts archived when included", () => {
    const summary = buildWorkspaceSummary(all, { includeArchived: true });
    expect(summary.byStatus.archived).toBe(1);
    expect(summary.total).toBe(4);
    expect(summary.active).toBe(2);
  });
});

describe("parseWorkspaceFilters", () => {
  it("parses valid params", () => {
    const filters = parseWorkspaceFilters(
      new URLSearchParams(
        "status=ideas&type=video&q=%20brake%20&week=2026-12-07&includeArchived=true"
      )
    );
    expect(filters).toEqual({
      status: "ideas",
      type: "video",
      q: "brake",
      week: "2026-12-07",
      includeArchived: true,
    });
  });

  it("falls back to defaults for invalid values", () => {
    expect(
      parseWorkspaceFilters({ status: "bogus", type: "gif", week: "nope" })
    ).toEqual(DEFAULT_WORKSPACE_FILTERS);
  });
});

describe("listWorkspaceWeeks", () => {
  it("dedupes and sorts newest first", () => {
    expect(
      listWorkspaceWeeks([
        ...runs,
        { id: "run-c", week_start: "2026-12-07", status: "complete" },
      ])
    ).toEqual(["2026-12-07", "2026-11-30"]);
  });
});

describe("sortWorkspacePosts", () => {
  it("floats needs-attention and review ahead of newer approved content", () => {
    const failed = makePost({ id: "failed", pipeline_stage: "failed" });
    const approved = makePost({
      id: "approved",
      gate2_status: "approved",
      created_at: "2026-12-10T10:00:00.000Z",
    });
    expect(
      sortWorkspacePosts([approved, review, failed]).map((p) => p.id)
    ).toEqual(["failed", "review", "approved"]);
  });
});

describe("getAvailableActions", () => {
  it("offers approve and reject idea for ideas", () => {
    expect(getAvailableActions(idea, { canAuthorize: false })).toEqual([
      "approve_idea",
      "reject_idea",
      "archive",
    ]);
  });

  it("hides authorize publication for UAT-marked posts", () => {
    const approvedUat = makePost({
      gate2_status: "approved",
      concept: "__PHASE24_VAL_UAT__ Fleet readiness concept",
    });
    expect(
      getAvailableActions(approvedUat, { canAuthorize: true })
    ).not.toContain("authorize_publication");
  });

  it("offers approve creative only to final approvers for ready_for_review", () => {
    expect(getAvailableActions(review, { canAuthorize: true })).toEqual([
      "approve_creative",
      "request_changes",
      "archive",
    ]);
    expect(getAvailableActions(review, { canAuthorize: false })).toEqual([
      "request_changes",
      "archive",
    ]);
    expect(getNextActionLabel(review, { canAuthorize: false })).toBe(
      "Awaiting final approval"
    );
  });

  it("only offers authorize publication to approvers", () => {
    const approved = makePost({ gate2_status: "approved" });
    expect(getAvailableActions(approved, { canAuthorize: true })).toContain(
      "authorize_publication"
    );
    expect(getAvailableActions(approved, { canAuthorize: false })).not.toContain(
      "authorize_publication"
    );
    expect(getNextActionLabel(approved, { canAuthorize: false })).toBe(
      "Awaiting approver"
    );
  });

  it("offers retry only for retryable failed production", () => {
    const failed = makePost({ pipeline_stage: "failed" });
    expect(getAvailableActions(failed, { canAuthorize: false })).toContain("retry");

    const rejected = makePost({ gate1_status: "rejected", pipeline_stage: "rejected" });
    expect(getAvailableActions(rejected, { canAuthorize: false })).not.toContain(
      "retry"
    );
  });

  it("does not offer archive for archived posts", () => {
    expect(getAvailableActions(archived, { canAuthorize: true })).toEqual([]);
  });

  it("offers Edit in Creative Center for produced static advertisements", () => {
    const produced = makePost({
      content_type: "Image",
      image_url: "https://example.test/ad.jpg",
      gate2_status: "pending",
      pipeline_stage: "ready",
    });
    expect(getAvailableActions(produced, { canAuthorize: false })).toContain(
      "edit_creative"
    );
  });

  it("keeps standalone advertisements reviewable, editable, and authorizable", () => {
    const standalone = makePost({
      run_id: null,
      overstock_sku: "96MP805",
      content_type: "Image",
      image_url: "https://example.test/econo.jpg",
      gate1_status: "approved",
      gate2_status: "pending",
      pipeline_stage: "ready",
    });
    expect(getAvailableActions(standalone, { canAuthorize: true })).toEqual([
      "approve_creative",
      "request_changes",
      "edit_creative",
      "archive",
    ]);
    expect(getAvailableActions(standalone, { canAuthorize: false })).toEqual([
      "request_changes",
      "edit_creative",
      "archive",
    ]);
    expect(
      getAvailableActions(
        { ...standalone, gate2_status: "approved" },
        { canAuthorize: true }
      )
    ).toContain("authorize_publication");
  });
});

describe("getPostHeadline", () => {
  it("uses the first line of the concept and truncates", () => {
    expect(getPostHeadline({ concept: "Line one\nLine two", caption: null })).toBe(
      "Line one"
    );
    expect(
      getPostHeadline({ concept: "x".repeat(200), caption: null }, 20)
    ).toHaveLength(20);
  });

  it("falls back to caption then a placeholder", () => {
    expect(getPostHeadline({ concept: null, caption: "Caption text" })).toBe(
      "Caption text"
    );
    expect(getPostHeadline({ concept: " ", caption: null })).toBe(
      "Untitled content"
    );
  });
});

describe("production campaign selection, Jamaica week calculation & UAT run isolation", () => {
  it("computes Monday week_start in America/Jamaica timezone even when UTC is already Monday", () => {
    // Thursday Dec 10, 2026 18:05 JA (23:05 UTC) -> Monday 2026-12-07
    expect(getJamaicaWeekStartIso(new Date("2026-12-10T23:05:00Z"))).toBe(
      "2026-12-07"
    );
    // Sunday Dec 13, 2026 21:00 JA = Monday Dec 14, 2026 02:00 UTC -> STILL 2026-12-07 in Jamaica!
    expect(getJamaicaWeekStartIso(new Date("2026-12-14T02:00:00Z"))).toBe(
      "2026-12-07"
    );
    // Monday Dec 14, 2026 00:05 JA = Monday Dec 14, 2026 05:05 UTC -> rolls to 2026-12-14
    expect(getJamaicaWeekStartIso(new Date("2026-12-14T05:05:00Z"))).toBe(
      "2026-12-14"
    );
  });

  it("excludes 2099 UAT runs and UAT-flagged runs in production while preserving all genuine production runs", () => {
    const runs = [
      {
        id: "run-uat",
        week_start: "2099-12-20",
        status: "gate1_pending",
        trend_brief: { live_uat: true, phase3_controlled_uat: true },
      },
      {
        id: "run-prod-new",
        week_start: "2026-09-28",
        status: "complete",
        trend_brief: { industry: "Automotive" },
      },
      {
        id: "run-prod-old",
        week_start: "2026-09-21",
        status: "complete",
        trend_brief: null,
      },
    ];

    expect(isUatContentRun(runs[0])).toBe(true);
    expect(isUatContentRun(runs[1])).toBe(false);
    expect(isUatContentRun(runs[2])).toBe(false);

    const prodVisible = filterVisibleContentRuns(runs, {
      showControlledUat: false,
    });
    expect(prodVisible.map((r) => r.week_start)).toEqual([
      "2026-09-28",
      "2026-09-21",
    ]);

    const localUatVisible = filterVisibleContentRuns(runs, {
      showControlledUat: true,
    });
    expect(localUatVisible.map((r) => r.week_start)).toEqual([
      "2099-12-20",
      "2026-09-28",
      "2026-09-21",
    ]);
  });

  it("never defaults production workspace to 2099 UAT week and prefers active Jamaica week when present", () => {
    const runsWithoutCurrent: WorkspaceRun[] = [
      { id: "run-uat", week_start: "2099-12-20", status: "gate1_pending" },
      { id: "run-sep28", week_start: "2026-09-28", status: "complete" },
      { id: "run-sep21", week_start: "2026-09-21", status: "complete" },
    ];

    // Production without a 2026-12-07 run yet: falls back to newest genuine production run, never 2099-12-20
    expect(
      resolveDefaultWorkspaceWeek(runsWithoutCurrent, "2026-12-07", {
        showControlledUat: false,
      })
    ).toBe("2026-09-28");

    // Production once 2026-12-07 campaign exists: defaults directly to 2026-12-07
    const runsWithCurrent: WorkspaceRun[] = [
      ...runsWithoutCurrent,
      { id: "run-dec07", week_start: "2026-12-07", status: "gate1_pending" },
    ];
    expect(
      resolveDefaultWorkspaceWeek(runsWithCurrent, "2026-12-07", {
        showControlledUat: false,
      })
    ).toBe("2026-12-07");

    // Local controlled UAT preserves defaulting to 2099-12-20
    expect(
      resolveDefaultWorkspaceWeek(runsWithoutCurrent, "2099-12-20", {
        showControlledUat: true,
      })
    ).toBe("2099-12-20");
  });
});
