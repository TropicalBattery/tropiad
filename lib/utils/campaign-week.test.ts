import { describe, expect, it } from "vitest";

import { formatCampaignWeek } from "@/lib/utils/campaign-week";
import { getPipelineStageIndex } from "@/lib/utils/client-dashboard";
import type { ContentRun, Post } from "@/lib/supabase/types";

describe("campaign week display", () => {
  it("keeps a date-only campaign week on the stored calendar day", () => {
    expect(formatCampaignWeek("2026-12-07")).toBe("Dec 7, 2026");
  });
});

describe("Gate 1 pipeline completion", () => {
  it("keeps Gate 1 incomplete while any concept is still pending", () => {
    const run = { id: "run-1", status: "gate1_pending" } as ContentRun;
    const posts = [
      { run_id: "run-1", gate1_status: "approved" },
      { run_id: "run-1", gate1_status: "pending" },
    ] as Post[];
    expect(getPipelineStageIndex(run, [], posts)).toBe(2);
  });

  it("marks Gate 1 complete only after every concept is approved or rejected", () => {
    const run = { id: "run-1", status: "gate1_pending" } as ContentRun;
    const posts = [
      { run_id: "run-1", gate1_status: "approved" },
      { run_id: "run-1", gate1_status: "rejected" },
    ] as Post[];
    expect(getPipelineStageIndex(run, [], posts)).toBe(3);
  });
});
