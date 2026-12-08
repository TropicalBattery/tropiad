import { describe, expect, it } from "vitest";

import {
  GENERATION_CLAIM_PREFIX,
  isGenerationClaimToken,
  makeGenerationClaimToken,
} from "@/lib/agents/generation-claim";

describe("generation claim tokens", () => {
  it("creates claim tokens with durable prefix", () => {
    const token = makeGenerationClaimToken();
    expect(token.startsWith(GENERATION_CLAIM_PREFIX)).toBe(true);
    expect(isGenerationClaimToken(token)).toBe(true);
    expect(isGenerationClaimToken("operations/abc")).toBe(false);
    expect(isGenerationClaimToken(null)).toBe(false);
  });
});
