import { describe, expect, it } from "vitest";

import {
  resolveCampaignStartEligibility,
  resolveCampaignStartWeek,
} from "@/lib/utils/campaign-start";

const olderGate1 = {
  id: "run-dec07",
  week_start: "2026-12-07",
  status: "gate1_pending",
};

describe("campaign start week", () => {
  it("uses the Jamaica calendar week outside controlled UAT", () => {
    expect(
      resolveCampaignStartWeek({
        controlledUatEnabled: false,
        now: new Date("2026-12-14T16:00:00Z"),
      })
    ).toEqual({
      calendarWeekStart: "2026-12-14",
      targetWeek: "2026-12-14",
    });
  });

  it("keeps the isolated UAT week as the local controlled start target", () => {
    expect(
      resolveCampaignStartWeek({
        controlledUatEnabled: true,
        uatWeekStart: "2099-12-20",
        now: new Date("2026-12-14T16:00:00Z"),
      })
    ).toEqual({
      calendarWeekStart: "2026-12-14",
      targetWeek: "2099-12-20",
    });
  });
});

describe("campaign start eligibility", () => {
  it("allows a new calendar-week campaign while an older campaign awaits Gate 1", () => {
    const eligibility = resolveCampaignStartEligibility({
      calendarWeekStart: "2026-12-14",
      targetWeek: "2026-12-14",
      runs: [olderGate1],
    });

    expect(eligibility.canStartNewCampaign).toBe(true);
    expect(eligibility.action).toBe("start");
    expect(eligibility.previousAwaitingRun?.id).toBe("run-dec07");
  });

  it("allows a new campaign while an older campaign awaits Gate 2", () => {
    const eligibility = resolveCampaignStartEligibility({
      calendarWeekStart: "2026-12-14",
      targetWeek: "2026-12-14",
      runs: [{ ...olderGate1, status: "gate2_pending" }],
    });

    expect(eligibility.canStartNewCampaign).toBe(true);
    expect(eligibility.action).toBe("start");
  });

  it("prevents a second campaign for the same week and offers view for an existing approval campaign", () => {
    const eligibility = resolveCampaignStartEligibility({
      calendarWeekStart: "2026-12-14",
      targetWeek: "2026-12-14",
      runs: [
        olderGate1,
        { id: "run-dec14", week_start: "2026-12-14", status: "gate1_pending" },
      ],
    });

    expect(eligibility.canStartNewCampaign).toBe(false);
    expect(eligibility.action).toBe("view");
    expect(eligibility.currentWeekRun?.id).toBe("run-dec14");
  });

  it("offers progress while the current week is still generating", () => {
    const eligibility = resolveCampaignStartEligibility({
      calendarWeekStart: "2026-12-14",
      targetWeek: "2026-12-14",
      runs: [{ id: "run-dec14", week_start: "2026-12-14", status: "pending" }],
    });

    expect(eligibility.canStartNewCampaign).toBe(false);
    expect(eligibility.action).toBe("progress");
  });

  it("offers recovery when the current week campaign failed", () => {
    const eligibility = resolveCampaignStartEligibility({
      calendarWeekStart: "2026-12-14",
      targetWeek: "2026-12-14",
      runs: [{ id: "run-dec14", week_start: "2026-12-14", status: "failed" }],
    });

    expect(eligibility.canStartNewCampaign).toBe(false);
    expect(eligibility.action).toBe("recover");
  });
});
