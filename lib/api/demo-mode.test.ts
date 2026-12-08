import { afterEach, describe, expect, it } from "vitest";

import {
  assertPublishingAllowed,
  isDemoMode,
  isPublishingEnabled,
} from "@/lib/api/demo-mode";

const ORIGINAL = { ...process.env };

afterEach(() => {
  process.env = { ...ORIGINAL };
});

describe("demo mode", () => {
  it("blocks publishing when demo mode is on", () => {
    process.env.TROPIAD_DEMO_MODE = "true";
    process.env.TROPIAD_PUBLISHING_ENABLED = "true";
    expect(isDemoMode()).toBe(true);
    expect(isPublishingEnabled()).toBe(false);
    expect(() => assertPublishingAllowed()).toThrow(/DEMO_MODE/);
  });

  it("blocks publishing when publishing flag is false", () => {
    process.env.TROPIAD_DEMO_MODE = "false";
    process.env.TROPIAD_PUBLISHING_ENABLED = "false";
    expect(isPublishingEnabled()).toBe(false);
    expect(() => assertPublishingAllowed()).toThrow(/PUBLISHING_ENABLED/);
  });
});
