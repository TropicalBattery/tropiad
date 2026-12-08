import { describe, expect, it } from "vitest";

import {
  isApprovedAwaitingPublish,
  isAuthorizedPendingPublish,
  isPublishAuthorized,
} from "@/lib/agents/publish-authorization";

describe("publish authorization", () => {
  it("does not treat Gate 2 approval alone as publish authorization", () => {
    expect(
      isPublishAuthorized({
        gate2_status: "approved",
        pipeline_stage: "ready",
        scheduled_at: null,
        zernio_post_id: null,
        published_at: null,
      })
    ).toBe(false);
  });

  it("requires scheduled_at for authorization", () => {
    expect(
      isPublishAuthorized({
        gate2_status: "approved",
        pipeline_stage: "ready",
        scheduled_at: "2026-12-10T14:00:00.000Z",
        zernio_post_id: null,
        published_at: null,
      })
    ).toBe(true);
  });

  it("identifies approved-awaiting-publish creatives", () => {
    expect(
      isApprovedAwaitingPublish({
        gate2_status: "approved",
        pipeline_stage: "ready",
        scheduled_at: null,
        zernio_post_id: null,
        published_at: null,
      })
    ).toBe(true);

    expect(
      isAuthorizedPendingPublish({
        gate2_status: "approved",
        pipeline_stage: "ready",
        scheduled_at: "2026-12-10T14:00:00.000Z",
        zernio_post_id: null,
        published_at: null,
      })
    ).toBe(true);
  });

  it("short-circuits already published posts as authorized", () => {
    expect(
      isPublishAuthorized({
        gate2_status: "approved",
        pipeline_stage: "published",
        scheduled_at: null,
        zernio_post_id: "z-1",
        published_at: "2026-10-01T00:00:00.000Z",
      })
    ).toBe(true);
  });
});
