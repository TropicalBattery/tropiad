import { describe, expect, it } from "vitest";

import { creativeApiError } from "@/lib/creative/document/api";
import {
  CreativeDocumentConflictError,
  CreativeStoreUnavailableError,
} from "@/lib/creative/document/store";

describe("Creative Center API errors", () => {
  it("maps stale saves to HTTP 409 and missing tables to HTTP 503", async () => {
    const conflict = creativeApiError(new CreativeDocumentConflictError(1, 2));
    expect(conflict.status).toBe(409);
    await expect(conflict.json()).resolves.toMatchObject({
      error: expect.stringMatching(/revision conflict/i),
    });

    const missing = creativeApiError(new CreativeStoreUnavailableError());
    expect(missing.status).toBe(503);
  });
});
