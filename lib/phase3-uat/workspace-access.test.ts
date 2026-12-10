import { describe, expect, it } from "vitest";

import { liveUatWorkspaceBlockedMessage } from "@/lib/phase3-uat/workspace-access";

describe("liveUatWorkspaceBlockedMessage", () => {
  it("avoids raw /live-uat-only copy", () => {
    const message = liveUatWorkspaceBlockedMessage("approved");
    expect(message.toLowerCase()).toContain("live uat");
    expect(message).not.toMatch(/must be approved in \/live-uat/i);
  });
});
