import { afterEach, describe, expect, it } from "vitest";

import { assertAuthorizedPaidTestGeneration } from "@/lib/api/authorized-test-generation";

describe("authorized paid test generation", () => {
  const original = { ...process.env };

  afterEach(() => {
    process.env = { ...original };
  });

  it("blocks when ALLOW_PAID_TEST_GENERATION is false", () => {
    process.env.ALLOW_PAID_TEST_GENERATION = "false";
    process.env.CREATIVE_PAID_IMAGE_TESTING = "false";
    process.env.CRON_SECRET = "test-secret";
    const request = new Request("http://localhost/api/admin/test-creatomate", {
      method: "POST",
      headers: { Authorization: "Bearer test-secret" },
    });
    const blocked = assertAuthorizedPaidTestGeneration(request);
    expect(blocked?.status).toBe(403);
  });

  it("allows when flag + secret match", () => {
    process.env.ALLOW_PAID_TEST_GENERATION = "true";
    process.env.CRON_SECRET = "test-secret";
    const request = new Request("http://localhost/api/admin/test-creatomate", {
      method: "POST",
      headers: { Authorization: "Bearer test-secret" },
    });
    expect(assertAuthorizedPaidTestGeneration(request)).toBeNull();
  });
});
