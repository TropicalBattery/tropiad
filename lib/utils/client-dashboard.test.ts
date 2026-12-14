import { describe, expect, it } from "vitest";

import type { Post } from "@/lib/supabase/types";
import {
  isAwaitingReview,
  isGate2PendingApproval,
} from "@/lib/utils/client-dashboard";

function makePost(overrides: Partial<Post> = {}): Post {
  return {
    gate1_status: "approved",
    gate2_status: "pending",
    pipeline_stage: "ready",
    archived_at: null,
    ...overrides,
  } as Post;
}

describe("dashboard review membership", () => {
  it("includes active Gate 1 and Gate 2 review posts", () => {
    expect(isAwaitingReview(makePost({ gate1_status: "pending" }))).toBe(true);
    expect(isGate2PendingApproval(makePost())).toBe(true);
  });

  it("excludes archived advertisements from active review surfaces", () => {
    const archived = makePost({
      archived_at: "2026-12-13T16:13:49.560Z",
    });
    expect(isAwaitingReview(archived)).toBe(false);
    expect(isGate2PendingApproval(archived)).toBe(false);
  });
});
