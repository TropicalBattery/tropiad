import fs from "fs";
import os from "os";
import path from "path";
import sharp from "sharp";
import { describe, expect, it, vi } from "vitest";

import {
  fitFontSizeToWidth,
  measureFontTextWidth,
  sanitizeOverlayTextForBundledFont,
  svgTextPath,
  verifyGlyphCoverage,
} from "@/lib/creative/fonts";
import {
  OUTPUT_HEIGHT,
  OUTPUT_WIDTH,
  V2_CAPTION_STYLE,
  renderBrandClosingPng,
  renderCaptionPng,
  renderProductHeroPng,
} from "@/lib/video/cinematic/assemble";
import {
  runCinematicVideoPipeline,
  type CinematicArtifactStore,
  type CinematicJobRepository,
} from "@/lib/video/cinematic/pipeline";
import type {
  KieVideoProvider,
  ReferenceImageProvider,
  VoiceoverProvider,
} from "@/lib/video/cinematic/providers";
import {
  CINEMATIC_VIDEO_ENGINE,
  createInitialCinematicMetrics,
  type CinematicStoryboard,
} from "@/lib/video/cinematic/types";
import { validateVideoOverlayPng } from "@/lib/video/cinematic/validate-overlays";
import { buildContactSheet } from "@/lib/video/programmatic/v2/contact-sheet";
import {
  renderCtaPill,
  renderTextOverlay,
  wrapTextToWidth,
} from "@/lib/video/programmatic/v2/typography";

function makePersistedStoryboard(): CinematicStoryboard {
  return {
    engine: CINEMATIC_VIDEO_ENGINE,
    title: "Power the Grand Market Vibes",
    category: "seasonal",
    product: null,
    creative_concept: "Grand Market Eve celebration powered by Tropical Battery.",
    visual_continuity_bible: {
      vehicle: "Silver Toyota Corolla",
      protagonist: "Jamaican man in white linen shirt",
      setting_and_lighting: "Festive Jamaican street at night",
    },
    audio_direction: {
      voice_profile: "Warm Jamaican narrator",
      music_direction: "Upbeat festive track",
      sfx_cues: [],
    },
    scenes: [
      {
        scene_number: 1,
        type: "ai_video",
        title: "Street Alive",
        duration_sec: 5,
        narrative_purpose: "Hook",
        visual_description: "Festive street",
        camera_direction: "Slow push-in",
        reference_image_prompt: "Festive street",
        video_motion_prompt: "Slow push-in",
        authentic_product_placement: "None",
        narration: "Grand Market night.",
        captions: ["Grand Market Night 🎄", "The whole community outside"],
        transition_out: "crossfade",
        transition_duration_sec: 0.35,
      },
      {
        scene_number: 2,
        type: "ai_video",
        title: "Bass Rolling",
        duration_sec: 5,
        narrative_purpose: "Build",
        visual_description: "Car doors open",
        camera_direction: "Medium shot",
        reference_image_prompt: "Car doors open",
        video_motion_prompt: "Gentle drift",
        authentic_product_placement: "None",
        narration: "Doors open, bass rolling.",
        captions: ["Doors open. Bass rolling. 🔊"],
        transition_out: "crossfade",
        transition_duration_sec: 0.35,
      },
      {
        scene_number: 3,
        type: "ai_video",
        title: "Lights Everywhere",
        duration_sec: 5,
        narrative_purpose: "Peak",
        visual_description: "LED lights",
        camera_direction: "Upward tilt",
        reference_image_prompt: "LED lights",
        video_motion_prompt: "Upward tilt",
        authentic_product_placement: "None",
        narration: "Lights everywhere.",
        captions: ["Lights everywhere ✨"],
        transition_out: "crossfade",
        transition_duration_sec: 0.35,
      },
      {
        scene_number: 4,
        type: "ai_video",
        title: "Power Behind the Vibe",
        duration_sec: 5,
        narrative_purpose: "Payoff",
        visual_description: "Crowd celebrating",
        camera_direction: "Pull back",
        reference_image_prompt: "Crowd celebrating",
        video_motion_prompt: "Pull back",
        authentic_product_placement: "None",
        narration: "Behind every vibe — power.",
        captions: ["Behind every vibe — power 🔋"],
        transition_out: "crossfade",
        transition_duration_sec: 0.35,
      },
      {
        scene_number: 5,
        type: "product_hero",
        title: "Power Behind the Party",
        duration_sec: 5.5,
        narrative_purpose: "Reveal",
        visual_description: "Dark studio stage",
        camera_direction: "Static",
        reference_image_prompt: null,
        video_motion_prompt: null,
        authentic_product_placement: "Programmatic hero",
        narration: "Audio batteries, inverters, LED lighting.",
        captions: ["Audio batteries. Inverters. LED lighting."],
        transition_out: "crossfade",
        transition_duration_sec: 0.35,
      },
      {
        scene_number: 6,
        type: "brand_closing",
        title: "Brand Close",
        duration_sec: 4.2,
        narrative_purpose: "CTA",
        visual_description: "Closing brand slate",
        camera_direction: "Static",
        reference_image_prompt: null,
        video_motion_prompt: null,
        authentic_product_placement: "Official Tropical Battery logo",
        narration: "Shop accessories at your nearest branch.",
        captions: [],
        transition_out: "fade_black",
        transition_duration_sec: 0.35,
      },
    ],
    closing_cta: {
      headline: "Power the Grand Market Vibes",
      cta_text: "Shop Accessories",
      tagline: "Tropical Battery — The Power Behind Your Celebration",
    },
  };
}

describe("Shared bundled Roboto typography across all video rendering paths", () => {
  it("sanitizes decorative emojis cleanly while preserving em-dash, middle dot, and currency punctuation", () => {
    expect(sanitizeOverlayTextForBundledFont("Grand Market Night 🎄")).toBe(
      "Grand Market Night"
    );
    expect(sanitizeOverlayTextForBundledFont("Doors open. Bass rolling. 🔊")).toBe(
      "Doors open. Bass rolling."
    );
    expect(sanitizeOverlayTextForBundledFont("Behind every vibe — power 🔋")).toBe(
      "Behind every vibe — power"
    );
    expect(verifyGlyphCoverage("Behind every vibe — power · J$18,500", 700).ok).toBe(
      true
    );
  });

  it("supports tracked letterSpacing and exact width fitting using pure <path> outlines", () => {
    const plainW = measureFontTextWidth("TRUSTED ISLANDWIDE", 24, 700, 0);
    const trackedW = measureFontTextWidth("TRUSTED ISLANDWIDE", 24, 700, 3.5);
    expect(trackedW).toBeGreaterThan(plainW + 40);

    const pathSvg = svgTextPath({
      text: "TRUSTED ISLANDWIDE",
      x: 540,
      y: 885,
      fontSize: 24,
      fontWeight: 700,
      letterSpacing: 3.5,
      fill: "#F8FAFC",
      anchor: "middle",
    });
    expect(pathSvg).toContain("<path ");
    expect(pathSvg).not.toContain("<text");

    const fit = fitFontSizeToWidth({
      text: "Audio batteries. Inverters. LED lighting.",
      maxWidthPx: 888,
      startFontPx: 47,
      minFontPx: 30,
      fontWeight: 700,
    });
    expect(fit.fits).toBe(true);
    expect(fit.width).toBeLessThanOrEqual(888);
    expect(fit.fontSize).toBeGreaterThanOrEqual(30);
  });

  it("renders and validates cinematic captions, product hero slates, and closing brand slates without OS fonts", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "tropiad-vid-typo-"));
    const logoPath = path.resolve(process.cwd(), "public/tbc-logo.png");
    try {
      const cap1 = path.join(tmpDir, "cap1.png");
      const capLong = path.join(tmpDir, "cap-long.png");
      await renderCaptionPng("Grand Market Night 🎄", V2_CAPTION_STYLE.liveActionBoxY, cap1);
      await renderCaptionPng(
        "Audio batteries. Inverters. LED lighting.",
        V2_CAPTION_STYLE.productHeroBoxY,
        capLong
      );
      expect((await sharp(cap1).metadata()).width).toBe(OUTPUT_WIDTH);
      expect((await sharp(capLong).metadata()).height).toBe(OUTPUT_HEIGHT);

      const heroNoProd = path.join(tmpDir, "hero-no-prod.png");
      await renderProductHeroPng({
        outPng: heroNoProd,
        logoPath,
        productImageBuffer: null,
        product: null,
        promotion: null,
        eyebrowText: "PROVEN STARTING POWER",
        fallbackTitle: "Power the Grand Market Vibes",
      });
      expect(fs.statSync(heroNoProd).size).toBeGreaterThan(20_000);

      const closingPng = path.join(tmpDir, "closing.png");
      await renderBrandClosingPng({
        outPng: closingPng,
        logoPath,
        headline: "Power the Grand Market Vibes",
        ctaText: "Shop Accessories",
        tagline: "Tropical Battery — The Power Behind Your Celebration",
        musicAttribution: 'Music: "Inspired" by Kevin MacLeod (incompetech.com) · CC BY 4.0',
      });
      expect(fs.statSync(closingPng).size).toBeGreaterThan(20_000);

      const closingTwoLineCta = path.join(tmpDir, "closing-2line.png");
      await renderBrandClosingPng({
        outPng: closingTwoLineCta,
        logoPath,
        headline: "Start Every Morning Strong.",
        ctaText: "Available at all Tropical Battery branches across Jamaica.",
        tagline: "Tropical Battery — Power You Can Trust.",
        musicAttribution: null,
      });
      expect(fs.statSync(closingTwoLineCta).size).toBeGreaterThan(20_000);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }, 20_000);

  it("rejects missing, collapsed, clipped, and low-contrast video overlay text", async () => {
    const W = 1080;
    const H = 300;
    const darkBg = await sharp({
      create: { width: W, height: H, channels: 4, background: { r: 13, g: 15, b: 20, alpha: 1 } },
    })
      .png()
      .toBuffer();

    // 1. Missing text (completely transparent text overlay)
    const emptyText = await sharp({
      create: { width: W, height: H, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } },
    })
      .png()
      .toBuffer();
    const missingRes = await validateVideoOverlayPng({
      compositedPng: darkBg,
      textOverlayPng: emptyText,
      expectedWidth: W,
      expectedHeight: H,
      regions: [
        {
          name: "closing_cta",
          text: "Shop Accessories",
          fontSize: 36,
          box: { x: 320, y: 120, w: 440, h: 48 },
          container: { x: 96, y: 90, w: 888, h: 124 },
        },
      ],
    });
    expect(missingRes.ok).toBe(false);
    expect(missingRes.issues.some((i) => i.code === "overlay_text_missing")).toBe(true);

    // 2. Collapsed text (tiny 4px high horizontal bar mimicking missing-glyph collapse)
    const collapsedSvg = `<svg width="${W}" height="${H}" xmlns="http://www.w3.org/2000/svg">
      <rect x="440" y="148" width="200" height="4" fill="#FFFFFF"/>
    </svg>`;
    const collapsedOverlay = await sharp(Buffer.from(collapsedSvg)).png().toBuffer();
    const collapsedComp = await sharp(darkBg)
      .composite([{ input: collapsedOverlay, left: 0, top: 0 }])
      .png()
      .toBuffer();
    const collapsedRes = await validateVideoOverlayPng({
      compositedPng: collapsedComp,
      textOverlayPng: collapsedOverlay,
      expectedWidth: W,
      expectedHeight: H,
      regions: [
        {
          name: "caption",
          text: "Grand Market Night",
          fontSize: 47,
          box: { x: 320, y: 120, w: 440, h: 55 },
          container: { x: 100, y: 90, w: 880, h: 116 },
        },
      ],
    });
    expect(collapsedRes.ok).toBe(false);
    expect(collapsedRes.issues.some((i) => i.code === "overlay_text_collapsed")).toBe(true);

    // 3. Clipped text extending outside container pill bounds
    const clippedSvg = `<svg width="${W}" height="${H}" xmlns="http://www.w3.org/2000/svg">
      ${svgTextPath({
        text: "EXTREMELY LONG OVERFLOWING LABEL",
        x: 540,
        y: 165,
        fontSize: 44,
        fontWeight: 800,
        fill: "#FFFFFF",
        anchor: "middle",
      })}
    </svg>`;
    const clippedOverlay = await sharp(Buffer.from(clippedSvg)).png().toBuffer();
    const clippedComp = await sharp(darkBg)
      .composite([{ input: clippedOverlay, left: 0, top: 0 }])
      .png()
      .toBuffer();
    const clippedRes = await validateVideoOverlayPng({
      compositedPng: clippedComp,
      textOverlayPng: clippedOverlay,
      expectedWidth: W,
      expectedHeight: H,
      regions: [
        {
          name: "pill_label",
          text: "EXTREMELY LONG OVERFLOWING LABEL",
          fontSize: 44,
          box: { x: 350, y: 120, w: 380, h: 52 },
          container: { x: 340, y: 95, w: 400, h: 110 },
        },
      ],
    });
    expect(clippedRes.ok).toBe(false);
    expect(clippedRes.issues.some((i) => i.code === "overlay_text_clipped")).toBe(true);

    // 4. Low-contrast dark-on-dark text
    const lowContrastSvg = `<svg width="${W}" height="${H}" xmlns="http://www.w3.org/2000/svg">
      ${svgTextPath({
        text: "Shop Accessories",
        x: 540,
        y: 165,
        fontSize: 36,
        fontWeight: 700,
        fill: "#181B22",
        anchor: "middle",
      })}
    </svg>`;
    const lowOverlay = await sharp(Buffer.from(lowContrastSvg)).png().toBuffer();
    const lowComp = await sharp(darkBg)
      .composite([{ input: lowOverlay, left: 0, top: 0 }])
      .png()
      .toBuffer();
    const lowRes = await validateVideoOverlayPng({
      compositedPng: lowComp,
      textOverlayPng: lowOverlay,
      expectedWidth: W,
      expectedHeight: H,
      regions: [
        {
          name: "closing_cta",
          text: "Shop Accessories",
          fontSize: 36,
          box: { x: 350, y: 125, w: 380, h: 48 },
          container: { x: 96, y: 90, w: 888, h: 124 },
          minContrastDelta: 60,
        },
      ],
    });
    expect(lowRes.ok).toBe(false);
    expect(lowRes.issues.some((i) => i.code === "overlay_text_low_contrast")).toBe(true);
  });

  it("renders programmatic V2 typography & contact sheet labels with bundled Roboto vector paths", async () => {
    const wrapped = wrapTextToWidth("Power the Grand Market Vibes", 360, 42, 3);
    expect(wrapped.lines.length).toBeGreaterThanOrEqual(2);
    expect(wrapped.fits).toBe(true);

    const overlayBuf = await renderTextOverlay({
      width: 600,
      height: 160,
      lines: ["Power the Grand Market", "Vibes All Night"],
      fontPx: 38,
      align: "center",
      color: "#FFFFFF",
      shadow: true,
    });
    expect(overlayBuf.length).toBeGreaterThan(2000);

    const pillBuf = await renderCtaPill({
      width: 360,
      height: 76,
      label: "Shop Accessories",
      bg: "#D32F2F",
      fg: "#FFFFFF",
    });
    expect(pillBuf.length).toBeGreaterThan(1500);

    const frame = await sharp({
      create: { width: 120, height: 180, channels: 3, background: "#1F2937" },
    })
      .jpeg()
      .toBuffer();
    const sheet = await buildContactSheet({
      frames: [frame, frame],
      labels: ["Scene 1", "Scene 6 Closing"],
    });
    expect(sheet.length).toBeGreaterThan(2000);
  });

  it("contains ZERO OS-dependent SVG <text> or FFmpeg drawtext calls across all production creative & video modules", () => {
    const roots = [
      path.resolve(process.cwd(), "lib/creative"),
      path.resolve(process.cwd(), "lib/video"),
    ];
    const offending: string[] = [];

    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          walk(full);
        } else if (
          entry.isFile() &&
          /\.(ts|tsx)$/.test(entry.name) &&
          !entry.name.endsWith(".test.ts") &&
          !entry.name.endsWith(".test.tsx")
        ) {
          const content = fs.readFileSync(full, "utf8");
          if (/<text[\s>]/.test(content) || /\bdrawtext\b/.test(content)) {
            offending.push(path.relative(process.cwd(), full));
          }
        }
      }
    };

    for (const r of roots) walk(r);
    expect(offending).toEqual([]);
  });

  it("executes zero-additional-provider-cost reassembly reusing persisted storyboard, clips, and source job narration WAVs", async () => {
    const sourceJobId = "0c592dc5-2366-40fa-9315-eabb3fad8ce6";
    const newJobId = "reassemble-job-1";
    const companyId = "company-1";
    const postId = "7d05bb7e-60c6-4c1e-9bc4-7f805232154a";
    const sourcePrefix = `${companyId}/${postId}/cinematic/${sourceJobId}`;

    const storage = new Map<string, Buffer>();
    for (let i = 1; i <= 4; i++) {
      storage.set(`${sourcePrefix}/clips/scene-${i}.mp4`, Buffer.from(`clip-${i}`));
    }
    for (let i = 1; i <= 6; i++) {
      storage.set(`${sourcePrefix}/audio/line-${i}.wav`, Buffer.from(`wav-${i}`));
    }

    const artifactStore: CinematicArtifactStore = {
      uploadFile: vi.fn(async ({ storagePath, localPath }) => {
        storage.set(storagePath, fs.readFileSync(localPath));
        return { publicUrl: `https://example.test/${storagePath}`, storagePath };
      }),
      downloadFile: vi.fn(async (storagePath, localPath) => {
        const buf = storage.get(storagePath);
        if (!buf) return false;
        fs.mkdirSync(path.dirname(localPath), { recursive: true });
        fs.writeFileSync(localPath, buf);
        return true;
      }),
    };
    const jobRepo: CinematicJobRepository = {
      getCampaignCommittedCredits: vi.fn().mockResolvedValue(64),
      saveProgress: vi.fn().mockResolvedValue(undefined),
      finishJob: vi.fn().mockResolvedValue(undefined),
    };

    const claudeInvoker = vi.fn();
    const referenceProvider: ReferenceImageProvider = {
      generateReferenceImage: vi.fn(),
    };
    const kieProvider: KieVideoProvider = {
      model: "bytedance/v1-pro-fast-image-to-video",
      expectedCreditsPerClip: 16,
      getCreditBalance: vi.fn(),
      uploadReferenceImage: vi.fn(),
      createVideoTask: vi.fn(),
      getTaskStatus: vi.fn(),
      downloadVideo: vi.fn(),
    };
    const voiceoverProvider: VoiceoverProvider = {
      engine: "kokoro",
      synthesizeLine: vi.fn(),
    };

    const assembler = vi.fn(async ({ workDir, clipPathsByScene, narrationWavByScene }) => {
      expect(clipPathsByScene.size).toBe(4);
      expect(narrationWavByScene.size).toBe(6);
      const mp4Path = path.join(workDir, "final-commercial.mp4");
      const thumbPath = path.join(workDir, "final-thumb.jpg");
      const narrationPath = path.join(workDir, "narration-master.wav");
      fs.writeFileSync(mp4Path, Buffer.alloc(150_000, 1));
      fs.writeFileSync(thumbPath, Buffer.alloc(10_000, 2));
      fs.writeFileSync(narrationPath, Buffer.alloc(20_000, 3));
      return {
        mp4Path,
        thumbPath,
        narrationPath,
        captionCues: [],
        validation: {
          outputPath: mp4Path,
          thumbPath,
          fileSizeBytes: 150_000,
          durationSec: 29.9,
          movingFootageSec: 20,
          width: 1080,
          height: 1920,
          fps: 30,
          hasVideoStream: true,
          hasAudioStream: true,
          checksPassed: true,
          errors: [],
          validatedAt: new Date().toISOString(),
        },
      };
    });

    const metrics = createInitialCinematicMetrics({
      runId: "run-1",
      revisionMode: "reassemble",
    });
    metrics.artifacts.reusedFootageFromJobId = sourceJobId;
    metrics.clips = [1, 2, 3, 4].map((sceneNumber) => ({
      sceneNumber,
      status: "succeeded",
      taskId: `task-${sceneNumber}`,
      refImageUrl: null,
      refStoragePath: `${sourcePrefix}/refs/scene-${sceneNumber}.png`,
      clipStoragePath: `${sourcePrefix}/clips/scene-${sceneNumber}.mp4`,
      clipLocalPath: null,
      creditsReserved: 0,
      creditsConsumed: 0,
      balanceBefore: null,
      balanceAfter: null,
      costTimeSec: null,
      attempts: 1,
      error: null,
      updatedAt: new Date().toISOString(),
    }));

    const res = await runCinematicVideoPipeline(
      {
        jobId: newJobId,
        leaseToken: "lease-reassemble-1",
        postId,
        companyId,
        companyName: "Tropical Battery",
        runId: "run-1",
        platform: "instagram",
        concept: "Power the Grand Market Vibes",
        product: null,
        productImageBuffer: null,
        promotion: null,
        existingStoryboard: makePersistedStoryboard(),
        existingMetrics: metrics,
      },
      {
        artifactStore,
        jobRepo,
        claudeInvoker,
        referenceProvider,
        kieProvider,
        voiceoverProvider,
        assembler,
      }
    );

    expect(res.status).toBe("ready");
    expect(res.videoUrl).toContain("cinematic-");
    expect(claudeInvoker).not.toHaveBeenCalled();
    expect(referenceProvider.generateReferenceImage).not.toHaveBeenCalled();
    expect(kieProvider.getCreditBalance).not.toHaveBeenCalled();
    expect(kieProvider.createVideoTask).not.toHaveBeenCalled();
    expect(voiceoverProvider.synthesizeLine).not.toHaveBeenCalled();
    expect(assembler).toHaveBeenCalledTimes(1);

    // Fail-closed: if a clip is missing in reassemble mode, refuse to call paid providers
    storage.delete(`${sourcePrefix}/clips/scene-4.mp4`);
    const failedRes = await runCinematicVideoPipeline(
      {
        jobId: "reassemble-job-missing",
        leaseToken: "lease-reassemble-2",
        postId,
        companyId,
        companyName: "Tropical Battery",
        runId: "run-1",
        platform: "instagram",
        concept: "Power the Grand Market Vibes",
        product: null,
        productImageBuffer: null,
        promotion: null,
        existingStoryboard: makePersistedStoryboard(),
        existingMetrics: metrics,
      },
      {
        artifactStore,
        jobRepo,
        claudeInvoker,
        referenceProvider,
        kieProvider,
        voiceoverProvider,
        assembler,
      }
    );
    expect(failedRes.status).toBe("failed");
    expect(failedRes.errorMessage).toMatch(/refusing to invoke paid footage providers/i);
    expect(kieProvider.createVideoTask).not.toHaveBeenCalled();
    expect(referenceProvider.generateReferenceImage).not.toHaveBeenCalled();
  });

  it("includes bundled Roboto fonts and logo in the Vercel video worker tracing config", () => {
    const nextConfigText = fs.readFileSync(
      path.resolve(process.cwd(), "next.config.mjs"),
      "utf8"
    );
    expect(nextConfigText).toContain('"/api/internal/video-worker"');
    expect(nextConfigText).toContain('"./assets/fonts/**/*"');
    expect(nextConfigText).toContain('"./public/tbc-logo.png"');
    const globalExcludes = nextConfigText.match(
      /const GLOBAL_PLATFORM_EXCLUDES = \[([\s\S]*?)\];/
    )?.[1] ?? "";
    const heavyExcludes = nextConfigText.match(
      /const HEAVY_VIDEO_EXCLUDES = \[([\s\S]*?)\];/
    )?.[1] ?? "";
    expect(globalExcludes).not.toContain("assets/fonts");
    expect(heavyExcludes).not.toContain("assets/fonts");
  });
});
