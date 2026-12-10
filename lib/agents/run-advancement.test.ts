import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from: () => ({
      select: () => ({
        eq: () => ({
          eq: () =>
            Promise.resolve({
              data: [
                {
                  id: "post-1",
                  pipeline_stage: "ideation",
                  caption: null,
                  video_url: null,
                  branded_video_url: null,
                  image_url: null,
                },
              ],
              error: null,
            }),
        }),
      }),
    }),
  }),
}));

describe("run advancement scheduling", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.resetModules();
  });

  it("schedules deferred advance when lock is busy", async () => {
    vi.useFakeTimers();
    const advanceRun = vi.fn().mockResolvedValue({
      runId: "run-1",
      status: "gate1_pending",
      advanced: true,
    });
    vi.doMock("@/lib/agents/run-processor", () => ({ advanceRun }));

    const { scheduleDeferredAdvance, clearDeferredAdvance } = await import(
      "@/lib/agents/run-advancement"
    );
    scheduleDeferredAdvance("run-1", 1000, "lock_busy");
    expect(advanceRun).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1000);
    expect(advanceRun).toHaveBeenCalledWith("run-1");
    clearDeferredAdvance("run-1");
  });
});
