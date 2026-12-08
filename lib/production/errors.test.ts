import { describe, expect, it } from "vitest";

import { classifyProductionError } from "@/lib/production/errors";

describe("classifyProductionError", () => {
  it("classifies provider unavailable", () => {
    const result = classifyProductionError(new Error("model not found / retired"));
    expect(result.code).toBe("provider_unavailable");
  });

  it("classifies ambiguous submission", () => {
    const result = classifyProductionError(
      new Error("Unknown submission outcome — ambiguous token")
    );
    expect(result.code).toBe("ambiguous_submission");
  });

  it("classifies timeout", () => {
    const result = classifyProductionError(new Error("Request timed out"));
    expect(result.code).toBe("timeout");
  });

  it("falls back to unknown", () => {
    const result = classifyProductionError(new Error("something odd"));
    expect(result.code).toBe("unknown");
  });
});
