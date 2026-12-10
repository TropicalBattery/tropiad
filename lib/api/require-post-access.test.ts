import { beforeEach, describe, expect, it, vi } from "vitest";

const getSessionUser = vi.fn();
const createAdminClient = vi.fn();

vi.mock("@/lib/auth/session", () => ({
  getSessionUser: (...args: unknown[]) => getSessionUser(...args),
  getSessionUserResult: async (...args: unknown[]) => {
    const user = await getSessionUser(...args);
    return user
      ? { status: "authenticated", user }
      : { status: "unauthenticated", user: null };
  },
}));

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: (...args: unknown[]) => createAdminClient(...args),
}));

vi.mock("@/lib/config/single-company", () => ({
  getSingleCompanyId: () => "company-pinned",
}));

describe("requirePostMutationAccess", () => {
  beforeEach(() => {
    getSessionUser.mockReset();
    createAdminClient.mockReset();
  });

  it("rejects unauthenticated callers", async () => {
    getSessionUser.mockResolvedValue(null);
    const { requirePostMutationAccess } = await import(
      "@/lib/api/require-post-access"
    );
    const result = await requirePostMutationAccess("post-1");
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.response.status).toBe(401);
    }
  });

  it("rejects unauthorized roles", async () => {
    getSessionUser.mockResolvedValue({
      id: "u1",
      email: "x@y.com",
      role: "buyer",
    });
    const { requirePostMutationAccess } = await import(
      "@/lib/api/require-post-access"
    );
    const result = await requirePostMutationAccess("post-1");
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.response.status).toBe(401);
    }
  });

  it("rejects missing verified membership", async () => {
    getSessionUser.mockResolvedValue({
      id: "u1",
      email: "x@y.com",
      role: "approver",
      companyId: null,
      companySlug: null,
    });
    const { requirePostMutationAccess } = await import(
      "@/lib/api/require-post-access"
    );
    const result = await requirePostMutationAccess("post-1");
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.response.status).toBe(401);
    }
  });

  it("rejects cross-company posts", async () => {
    getSessionUser.mockResolvedValue({
      id: "u1",
      email: "x@y.com",
      role: "approver",
      companyId: "company-pinned",
      companySlug: "tropical-battery",
      membershipVerified: true,
    });
    const maybeSingle = vi.fn().mockResolvedValue({
      data: {
        id: "post-1",
        company_id: "other-company",
      },
      error: null,
    });
    createAdminClient.mockReturnValue({
      from: () => ({
        select: () => ({
          eq: () => ({
            maybeSingle,
          }),
        }),
      }),
    });

    const { requirePostMutationAccess } = await import(
      "@/lib/api/require-post-access"
    );
    const result = await requirePostMutationAccess("post-1");
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.response.status).toBe(403);
    }
  });

  it("allows authorized company members", async () => {
    getSessionUser.mockResolvedValue({
      id: "u1",
      email: "x@y.com",
      role: "marketing",
      companyId: "company-pinned",
      companySlug: "tropical-battery",
      membershipVerified: true,
    });
    const post = {
      id: "post-1",
      company_id: "company-pinned",
      gate1_status: "pending",
    };
    const maybeSingle = vi.fn().mockResolvedValue({ data: post, error: null });
    const admin = {
      from: () => ({
        select: () => ({
          eq: () => ({
            maybeSingle,
          }),
        }),
      }),
    };
    createAdminClient.mockReturnValue(admin);

    const { requirePostMutationAccess } = await import(
      "@/lib/api/require-post-access"
    );
    const result = await requirePostMutationAccess("post-1");
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.post.id).toBe("post-1");
      expect(result.companyId).toBe("company-pinned");
    }
  });
});
