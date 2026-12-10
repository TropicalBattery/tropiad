import {
  videoStoryboardSchema,
  type VideoProfile,
  type VideoScene,
  type VideoStoryboard,
} from "@/lib/video/programmatic/types";

export type StoryboardSceneInput = {
  headline: string;
  supportingText?: string | null;
  imageRef: string;
  role?: VideoScene["role"];
  durationSeconds?: number;
  motion?: VideoScene["motion"];
};

/**
 * Build a validated storyboard from marketing workflow instructions.
 * Does not embed prototype advertisements — callers supply scenes + image refs.
 */
export function buildVideoStoryboard(params: {
  profile: VideoProfile;
  scenes: StoryboardSceneInput[];
  brandName?: string;
  primaryColor?: string;
  accentColor?: string;
  audioRef?: string | null;
  ctaFooter?: string | null;
}): VideoStoryboard {
  if (params.scenes.length < 2) {
    throw new Error("A video storyboard requires at least two scenes.");
  }

  const scenes: VideoScene[] = params.scenes.map((scene, index) => {
    const role =
      scene.role ??
      (index === 0
        ? "intro"
        : index === params.scenes.length - 1
          ? "cta"
          : params.profile === "educational"
            ? "education"
            : params.profile === "lifestyle_reel"
              ? "lifestyle"
              : params.profile === "seasonal_promo"
                ? "seasonal"
                : "product");

    return {
      index,
      role,
      headline: scene.headline,
      supportingText: scene.supportingText ?? null,
      imageRef: scene.imageRef,
      durationSeconds: scene.durationSeconds ?? 2.5,
      motion: scene.motion ?? (index % 2 === 0 ? "in" : "pan"),
    };
  });

  return videoStoryboardSchema.parse({
    version: 1,
    profile: params.profile,
    aspectRatio: "9:16",
    width: 720,
    height: 1280,
    brandName: params.brandName ?? "Tropical Battery",
    primaryColor: params.primaryColor ?? "#C8102E",
    accentColor: params.accentColor ?? "#F5A000",
    scenes,
    audioRef: params.audioRef ?? null,
    ctaFooter: params.ctaFooter ?? "tropicalbattery.com",
  });
}

export function parseVideoStoryboard(raw: unknown): VideoStoryboard | null {
  const parsed = videoStoryboardSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

export function estimateStoryboardDurationSeconds(
  storyboard: VideoStoryboard
): number {
  const fade = 0.45;
  const n = storyboard.scenes.length;
  const sum = storyboard.scenes.reduce(
    (acc, scene) => acc + scene.durationSeconds,
    0
  );
  return Number((sum - fade * Math.max(0, n - 1)).toFixed(2));
}
