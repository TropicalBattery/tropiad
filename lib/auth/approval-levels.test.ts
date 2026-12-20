import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  canFinalApprove,
  canReview,
  FINAL_APPROVER_REQUIRED_MESSAGE,
} from "@/lib/auth/roles";

let sessionRole: string = "marketing";

const basePost = {
  id: "11111111-1111-1111-1111-111111111111",
  company_id: "company-1",
  platform: "Instagram",
  gate1_status: "approved",
  gate2_status: "pending",
  pipeline_stage: "ready",
};

vi.mock("@/lib/api/require-post-access", () => ({
  requirePostMutationAccess: vi.fn(async () => ({
    ok: true,
    sessionUser: { id: "u1", email: "user@example.test", role: sessionRole },
    companyId: "company-1",
    post: basePost,
    admin: {},
  })),
  requireAppSession: vi.fn(async () => ({
    ok: true,
    sessionUser: { id: "u1", email: "user@example.test", role: sessionRole },
    companyId: "company-1",
  })),
}));
vi.mock("@/lib/live-uat/isolation", () => ({ isLiveUatPost: () => false }));
vi.mock("@/lib/phase3-uat/workspace-access", () => ({
  isControlledWorkspaceUatPost: async () => false,
  liveUatWorkspaceBlockedMessage: () => "blocked",
}));
vi.mock("@/lib/overstock/validation", () => ({
  validatePostAtCheckpoint: async () => ({ blocked: true, summary: "stop-for-test", status: "hold" }),
}));
vi.mock("@/lib/agents/scheduler", () => ({ publishPost: vi.fn() }));
vi.mock("@/lib/agents/run-advancement", () => ({ kickAdvanceRun: vi.fn() }));
vi.mock("@/lib/audit/log", () => ({ writeAuditLog: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));

function jsonRequest(body: unknown): Request {
  return new Request("http://localhost/api", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

const ctx = { params: { id: basePost.id } };

async function errorOf(response: Response): Promise<string | null> {
  const payload = (await response.json()) as { error: string | null };
  return payload.error;
}

describe("role helpers", () => {
  it("maps marketing to reviewer and approver to final approver", () => {
    expect(canReview("marketing")).toBe(true);
    expect(canReview("approver")).toBe(true);
    expect(canFinalApprove("marketing")).toBe(false);
    expect(canFinalApprove("approver")).toBe(true);
    expect(canReview("buyer")).toBe(false);
    expect(canFinalApprove(null)).toBe(false);
  });
});

describe("server-side approval level enforcement", () => {
  beforeEach(() => {
    sessionRole = "marketing";
  });

  it("lets a reviewer reach Gate 1 approval but blocks Gate 2 approval", async () => {
    const { POST } = await import("@/app/api/posts/[id]/approve/route");

    const gate1 = await POST(jsonRequest({ gate: 1 }), ctx);
    expect(gate1.status).toBe(409); // passed the role check, stopped by the mocked validation hold

    const gate2 = await POST(jsonRequest({ gate: 2 }), ctx);
    expect(gate2.status).toBe(403);
    expect(await errorOf(gate2)).toBe(FINAL_APPROVER_REQUIRED_MESSAGE);
  });

  it("lets a final approver reach Gate 2 approval", async () => {
    sessionRole = "approver";
    const { POST } = await import("@/app/api/posts/[id]/approve/route");
    const response = await POST(jsonRequest({ gate: 2 }), ctx);
    expect(response.status).toBe(409);
  });

  it("blocks reviewers from publishing and lets approvers through the role check", async () => {
    const { POST } = await import("@/app/api/posts/[id]/publish/route");

    const asReviewer = await POST(jsonRequest({ immediate: true }), ctx);
    expect(asReviewer.status).toBe(403);
    expect(await errorOf(asReviewer)).toBe(FINAL_APPROVER_REQUIRED_MESSAGE);

    sessionRole = "approver";
    const asApprover = await POST(jsonRequest({ immediate: true }), ctx);
    expect(asApprover.status).toBe(400); // past the role check; post is not Gate 2 approved
    expect(await errorOf(asApprover)).toBe("Creative must be approved before publishing.");
  });

  it("blocks reviewers from authorizing publication", async () => {
    const { POST } = await import("@/app/api/posts/[id]/authorize-publish/route");
    const response = await POST(jsonRequest({ publishNow: true }), ctx);
    expect(response.status).toBe(403);
    expect(await errorOf(response)).toBe(FINAL_APPROVER_REQUIRED_MESSAGE);
  });

  it("blocks reviewers from rejecting at Gate 2", async () => {
    const { POST } = await import("@/app/api/posts/[id]/reject/route");
    const response = await POST(jsonRequest({ gate: "gate2", reasons: ["off-brand"] }), ctx);
    expect(response.status).toBe(403);
    expect(await errorOf(response)).toBe(FINAL_APPROVER_REQUIRED_MESSAGE);
  });

  it("blocks reviewers from inserting pre-approved or scheduled posts", async () => {
    const { POST } = await import("@/app/api/posts/route");
    const { NextRequest } = await import("next/server");
    const request = new NextRequest("http://localhost/api/posts", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        platform: "Instagram",
        content_type: "Image",
        gate2_status: "approved",
        scheduled_at: "2026-12-21T14:00:00.000Z",
      }),
    });
    const response = await POST(request);
    expect(response.status).toBe(403);
    expect(await errorOf(response)).toBe(FINAL_APPROVER_REQUIRED_MESSAGE);
  });
});
