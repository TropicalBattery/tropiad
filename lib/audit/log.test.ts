import { beforeEach, describe, expect, it, vi } from "vitest";

const insert = vi.fn();
const from = vi.fn(() => ({ insert }));

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: vi.fn(() => ({ from })),
}));

describe("writeAuditLog", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  it("inserts one row into audit_log with mapped columns", async () => {
    insert.mockResolvedValue({ error: null });
    const { writeAuditLog } = await import("./log");

    await writeAuditLog({
      actorEmail: "a@example.com",
      actorRole: "approver",
      action: "post.gate2_approved",
      entityType: "post",
      entityId: "11111111-1111-1111-1111-111111111111",
      metadata: { gate: 2 },
    });

    expect(from).toHaveBeenCalledWith("audit_log");
    expect(insert).toHaveBeenCalledWith({
      actor_email: "a@example.com",
      actor_role: "approver",
      action: "post.gate2_approved",
      entity_type: "post",
      entity_id: "11111111-1111-1111-1111-111111111111",
      metadata: { gate: 2 },
    });
  });

  it("swallows insert errors", async () => {
    insert.mockResolvedValue({ error: { message: "boom" } });
    const { writeAuditLog } = await import("./log");

    await expect(
      writeAuditLog({ actorEmail: null, actorRole: null, action: "post.published" })
    ).resolves.toBeUndefined();
  });

  it("swallows thrown errors", async () => {
    insert.mockRejectedValue(new Error("network down"));
    const { writeAuditLog } = await import("./log");

    await expect(
      writeAuditLog({ actorEmail: null, actorRole: null, action: "post.published" })
    ).resolves.toBeUndefined();
  });
});
