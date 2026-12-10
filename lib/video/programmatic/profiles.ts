import type { VideoProfile } from "@/lib/video/programmatic/types";

/**
 * Profile metadata only — scene imagery and copy come from the marketing
 * workflow / storyboard, never hardcoded prototype ads.
 */
export const VIDEO_PROFILE_META: Record<
  VideoProfile,
  { label: string; description: string; defaultSceneCount: number }
> = {
  product_showcase: {
    label: "Product showcase",
    description: "Authentic product photography with branded intro/CTA.",
    defaultSceneCount: 4,
  },
  lifestyle_reel: {
    label: "Lifestyle promotional reel",
    description: "Lifestyle and seasonal stills with promotional headlines.",
    defaultSceneCount: 5,
  },
  educational: {
    label: "Educational video",
    description: "Infographic and maintenance creatives with teaching beats.",
    defaultSceneCount: 4,
  },
  seasonal_promo: {
    label: "Seasonal promotional video",
    description: "Holiday or seasonal campaign scenes with CTA close.",
    defaultSceneCount: 4,
  },
};

export function isVideoProfile(value: string): value is VideoProfile {
  return value in VIDEO_PROFILE_META;
}
