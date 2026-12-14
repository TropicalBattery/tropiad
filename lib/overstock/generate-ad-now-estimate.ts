import type { AspectRatio } from "@/lib/creative/types";

export const STANDALONE_AD_PLATFORMS = ["instagram", "facebook"] as const;
export type StandaloneAdPlatform = (typeof STANDALONE_AD_PLATFORMS)[number];

export const STANDALONE_AD_ASPECT_RATIOS = ["1:1", "4:5", "9:16", "16:9"] as const;

export const STANDALONE_AD_COST_ESTIMATE_USD = {
  concept: 0.03,
  caption: 0.015,
  visualPrompt: 0.02,
  composition: 0,
  get total() {
    return this.concept + this.caption + this.visualPrompt + this.composition;
  },
} as const;

/** Default maximum authorized expenditure for one standalone advertisement. */
export const STANDALONE_AD_MAX_EXPENDITURE_USD = 0.1;

export function defaultStandaloneAspectRatio(
  platform: string
): AspectRatio {
  return platform.trim().toLowerCase() === "instagram" ? "4:5" : "4:5";
}

export function isStandaloneAdPlatform(
  value: string
): value is StandaloneAdPlatform {
  return (STANDALONE_AD_PLATFORMS as readonly string[]).includes(
    value.trim().toLowerCase()
  );
}

export function isStandaloneAdAspectRatio(value: string): value is AspectRatio {
  return (STANDALONE_AD_ASPECT_RATIOS as readonly string[]).includes(value);
}
