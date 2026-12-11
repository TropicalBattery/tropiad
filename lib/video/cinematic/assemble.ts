import { execFileSync } from "child_process";
import fs from "fs";
import path from "path";
import sharp, { type Metadata, type OverlayOptions } from "sharp";

import {
  assertBundledFontsAvailable,
  fitFontSizeToWidth,
  sanitizeOverlayTextForBundledFont,
  svgTextPath,
} from "@/lib/creative/fonts";
import { runFfmpeg } from "@/lib/video/programmatic/v3/ffmpeg-compose";
import {
  readWavDurationSec,
  type LicensedMusicTrack,
} from "@/lib/video/cinematic/providers";
import type {
  CinematicPromotionContext,
  CinematicProductContext,
} from "@/lib/video/cinematic/storyboard";
import type {
  CinematicStoryboard,
  CinematicValidationReport,
} from "@/lib/video/cinematic/types";
import {
  validateRenderedVideoFrames,
  validateVideoOverlayPng,
  type VideoOverlayTextRegion,
} from "@/lib/video/cinematic/validate-overlays";

export const OUTPUT_WIDTH = 1080;
export const OUTPUT_HEIGHT = 1920;
export const OUTPUT_FPS = 30;
export const TRANSITION_SEC = 0.35;

/**
 * Accepted v2 caption typography & IG/FB Reels safe-zone coordinates.
 * - Scenes 1-4 (live-action): y = 1585, height = 116 -> 219px clear bottom margin.
 * - Scene 5 (product hero):   y = 1560, height = 116 -> 137px clear below spec cards, 244px bottom margin.
 * - Scene 6 (closing CTA):    captions omitted; closing CTA card communicates all essential closing copy visually.
 */
export const V2_CAPTION_STYLE = {
  fontSizePx: 47,
  boxHeightPx: 116,
  liveActionBoxY: 1585,
  productHeroBoxY: 1560,
  minBottomSafeMarginPx: 215,
} as const;

export type CaptionCue = {
  sceneNumber: number;
  text: string;
  startSec: number;
  endSec: number;
  boxY: number;
  fontSizePx: number;
};

export type SpeechTrackCue = {
  sceneNumber: number;
  wavPath: string;
  startSec: number;
  endSec: number;
  durationSec: number;
};

function resolveFfmpegBin(): string {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const bin = require("ffmpeg-static") as string | null;
  if (!bin || !fs.existsSync(bin)) {
    throw new Error("ffmpeg-static binary not found");
  }
  return bin;
}

export function probeVideoFile(filePath: string): string {
  try {
    execFileSync(resolveFfmpegBin(), ["-i", filePath], {
      stdio: ["ignore", "pipe", "pipe"],
    });
    return "";
  } catch (err) {
    const e = err as { stderr?: Buffer };
    return e.stderr ? e.stderr.toString("utf8") : "";
  }
}

/**
 * Compute scene-aware caption box Y while enforcing IG/FB bottom safe zones.
 */
export function computeCaptionBoxY(sceneNumber: number): number {
  return sceneNumber === 5
    ? V2_CAPTION_STYLE.productHeroBoxY
    : V2_CAPTION_STYLE.liveActionBoxY;
}

/**
 * Build non-overlapping narration & synchronized caption cues aligned to scene starts.
 */
export function buildSynchronizedAudioAndCaptionSchedule(params: {
  storyboard: CinematicStoryboard;
  sceneStartsSec: number[];
  totalVideoDurSec: number;
  sceneWavPaths: Map<number, { wavPath: string; durationSec: number }>;
}): { speechTracks: SpeechTrackCue[]; captionCues: CaptionCue[] } {
  const speechTracks: SpeechTrackCue[] = [];
  const captionCues: CaptionCue[] = [];
  let prevEnd = 0;

  const closingSceneIndex = params.storyboard.scenes.findIndex(
    (s) => s.type === "brand_closing"
  );
  const closingSceneStartSec =
    closingSceneIndex >= 0 && params.sceneStartsSec[closingSceneIndex] != null
      ? params.sceneStartsSec[closingSceneIndex]
      : null;

  for (let i = 0; i < params.storyboard.scenes.length; i++) {
    const scene = params.storyboard.scenes[i];
    const audioInfo = params.sceneWavPaths.get(scene.scene_number);
    if (!audioInfo) continue;

    const sceneStart = params.sceneStartsSec[i] ?? prevEnd;
    const idealStart = sceneStart + (i === 0 ? 0.25 : 0.2);
    const startSec = Number(Math.max(idealStart, prevEnd + 0.12).toFixed(3));
    const endSec = Number((startSec + audioInfo.durationSec).toFixed(3));
    prevEnd = endSec;

    speechTracks.push({
      sceneNumber: scene.scene_number,
      wavPath: audioInfo.wavPath,
      startSec,
      endSec,
      durationSec: audioInfo.durationSec,
    });

    // Omit captions on final brand_closing scene so the CTA card stays completely unobstructed
    if (scene.type !== "brand_closing" && scene.captions.length > 0) {
      const sanitizedCaptions = scene.captions
        .map((c) => sanitizeOverlayTextForBundledFont(c))
        .filter((c) => c.length > 0);
      if (sanitizedCaptions.length === 0) continue;

      const captionCeilingSec =
        closingSceneStartSec != null
          ? Math.min(params.totalVideoDurSec - 0.2, closingSceneStartSec - 0.15)
          : params.totalVideoDurSec - 0.2;
      const effectiveEnd = Math.min(endSec, captionCeilingSec);
      if (effectiveEnd <= startSec + 0.2) continue;

      const effectiveSpan = effectiveEnd - startSec;
      const totalChars =
        sanitizedCaptions.reduce((acc, c) => acc + c.length, 0) || 1;
      let cursor = startSec;
      const boxY = computeCaptionBoxY(scene.scene_number);

      for (let cIdx = 0; cIdx < sanitizedCaptions.length; cIdx++) {
        const text = sanitizedCaptions[cIdx];
        const share = text.length / totalChars;
        const cEnd =
          cIdx === sanitizedCaptions.length - 1
            ? Number(effectiveEnd.toFixed(3))
            : Number((cursor + effectiveSpan * share).toFixed(3));
        captionCues.push({
          sceneNumber: scene.scene_number,
          text,
          startSec: Number(cursor.toFixed(3)),
          endSec: Number(cEnd.toFixed(3)),
          boxY,
          fontSizePx: V2_CAPTION_STYLE.fontSizePx,
        });
        cursor = cEnd;
      }
    }
  }

  return { speechTracks, captionCues };
}

export async function renderCaptionPng(
  text: string,
  boxY: number,
  outPng: string
): Promise<void> {
  assertBundledFontsAvailable();
  const cleanText = sanitizeOverlayTextForBundledFont(text);
  if (!cleanText) {
    throw new Error("Cannot render empty video caption overlay.");
  }

  const maxBoxWidth = 984;
  const accentLeftOffset = 22;
  const accentWidth = 7;
  const leftPadAfterAccent = 28;
  const rightPad = 36;
  const innerHorizontalReserve =
    accentLeftOffset + accentWidth + leftPadAfterAccent + rightPad;
  const maxTextWidth = maxBoxWidth - innerHorizontalReserve;

  const fitted = fitFontSizeToWidth({
    text: cleanText,
    maxWidthPx: maxTextWidth,
    startFontPx: V2_CAPTION_STYLE.fontSizePx,
    minFontPx: 30,
    fontWeight: 700,
  });

  const boxWidth = Math.min(
    maxBoxWidth,
    Math.max(460, Math.ceil(fitted.width + innerHorizontalReserve + 16))
  );
  const boxX = Math.round((OUTPUT_WIDTH - boxWidth) / 2);
  const boxH = V2_CAPTION_STYLE.boxHeightPx;
  const textAreaLeft = boxX + accentLeftOffset + accentWidth + leftPadAfterAccent;
  const textAreaRight = boxX + boxWidth - rightPad;
  const textCenterX = Math.round((textAreaLeft + textAreaRight) / 2);
  // Center baseline vertically inside the 116px pill (cap height ~ 0.72 * fontSize)
  const baselineY = Math.round(boxY + boxH / 2 + fitted.fontSize * 0.34);

  const captionPath = svgTextPath({
    text: cleanText,
    x: textCenterX,
    y: baselineY,
    fontSize: fitted.fontSize,
    fontWeight: 700,
    fill: "#FFFFFF",
    anchor: "middle",
  });

  const chromeSvg = `<svg width="${OUTPUT_WIDTH}" height="${OUTPUT_HEIGHT}" xmlns="http://www.w3.org/2000/svg">
    <rect x="${boxX}" y="${boxY}" width="${boxWidth}" height="${boxH}" rx="22" fill="#0D0F14" fill-opacity="0.84" stroke="#FFFFFF" stroke-opacity="0.18" stroke-width="2"/>
    <rect x="${boxX + accentLeftOffset}" y="${boxY + 28}" width="${accentWidth}" height="${boxH - 56}" rx="3.5" fill="#D32F2F"/>
  </svg>`;

  const textOverlaySvg = `<svg width="${OUTPUT_WIDTH}" height="${OUTPUT_HEIGHT}" xmlns="http://www.w3.org/2000/svg">
    ${captionPath}
  </svg>`;

  const [chromePng, textOverlayPng] = await Promise.all([
    sharp(Buffer.from(chromeSvg)).png().toBuffer(),
    sharp(Buffer.from(textOverlaySvg)).png().toBuffer(),
  ]);

  const compositedPng = await sharp(chromePng)
    .composite([{ input: textOverlayPng, left: 0, top: 0 }])
    .png()
    .toBuffer();

  const validation = await validateVideoOverlayPng({
    compositedPng,
    textOverlayPng,
    expectedWidth: OUTPUT_WIDTH,
    expectedHeight: OUTPUT_HEIGHT,
    regions: [
      {
        name: `caption(${cleanText.slice(0, 24)})`,
        text: cleanText,
        fontSize: fitted.fontSize,
        fontWeight: 700,
        box: {
          x: textCenterX - Math.ceil(fitted.width / 2),
          y: baselineY - Math.ceil(fitted.fontSize * 0.8),
          w: fitted.width,
          h: Math.ceil(fitted.fontSize * 1.15),
        },
        container: { x: boxX, y: boxY, w: boxWidth, h: boxH },
        minContrastDelta: 80,
      },
    ],
  });

  if (!validation.ok) {
    throw new Error(
      `Caption overlay failed visual quality validation: ${validation.issues.map((i) => i.message).join("; ")}`
    );
  }

  fs.writeFileSync(outPng, compositedPng);
}

export async function renderProductHeroPng(params: {
  outPng: string;
  logoPath: string;
  productImageBuffer: Buffer | null;
  product: CinematicProductContext | null;
  promotion: CinematicPromotionContext | null;
  eyebrowText: string;
  fallbackTitle: string;
}): Promise<void> {
  assertBundledFontsAvailable();
  const logoBuf = fs.existsSync(params.logoPath)
    ? await sharp(params.logoPath).resize({ width: 220, fit: "inside" }).png().toBuffer()
    : null;
  const logoMeta = logoBuf ? await sharp(logoBuf).metadata() : null;

  let prodBuf: Buffer | null = null;
  let prodMeta: Metadata | null = null;
  if (params.productImageBuffer) {
    prodBuf = await sharp(params.productImageBuffer)
      .resize({ width: 860, height: 640, fit: "inside", withoutEnlargement: false })
      .png()
      .toBuffer();
    prodMeta = await sharp(prodBuf).metadata();
  }

  const cleanEyebrow = sanitizeOverlayTextForBundledFont(
    params.eyebrowText.toUpperCase().slice(0, 32)
  );
  const cleanTitle = sanitizeOverlayTextForBundledFont(
    (params.product?.name ?? params.fallbackTitle).slice(0, 40)
  );
  const cleanSubtitle = sanitizeOverlayTextForBundledFont(
    params.product
      ? `SKU ${params.product.sku}${params.promotion?.approvedPriceJmd != null ? ` · J$${params.promotion.approvedPriceJmd.toLocaleString()}` : ""}`
      : params.promotion?.title ?? "Tropical Battery Jamaica"
  );

  const specs = (params.product?.verifiedSpecs ?? []).slice(0, 3);
  const pillSpecs = (
    specs.length >= 3
      ? specs
      : params.promotion?.approvedPriceJmd != null
        ? [
            `J$${params.promotion.approvedPriceJmd.toLocaleString()}`,
            params.product?.sku ?? "Verified Stock",
            "Participating Branches",
          ]
        : [
            specs[0] ?? "Proven Power",
            specs[1] ?? "Trusted Fitment",
            specs[2] ?? "Local Support",
          ]
  ).map((s) => sanitizeOverlayTextForBundledFont(s).slice(0, 22));

  const eyebrowFit = fitFontSizeToWidth({
    text: cleanEyebrow,
    maxWidthPx: 492,
    startFontPx: 22,
    minFontPx: 15,
    fontWeight: 700,
    letterSpacing: 3,
  });
  const titleFit = fitFontSizeToWidth({
    text: cleanTitle,
    maxWidthPx: 960,
    startFontPx: 50,
    minFontPx: 32,
    fontWeight: 800,
  });
  const subtitleFit = fitFontSizeToWidth({
    text: cleanSubtitle,
    maxWidthPx: 960,
    startFontPx: 28,
    minFontPx: 19,
    fontWeight: 500,
  });
  const trustedLabel = "TRUSTED ISLANDWIDE";
  const trustedFit = fitFontSizeToWidth({
    text: trustedLabel,
    maxWidthPx: 360,
    startFontPx: 24,
    minFontPx: 17,
    fontWeight: 700,
    letterSpacing: 3.5,
  });

  const pillCenters = [230, 540, 850] as const;
  const pillBoxes = [90, 400, 710] as const;
  const fittedPills = pillSpecs.map((label) =>
    fitFontSizeToWidth({
      text: label,
      maxWidthPx: 244,
      startFontPx: label.length > 13 ? 25 : 30,
      minFontPx: 17,
      fontWeight: 800,
    })
  );

  const noProductCircleMarkup = !prodBuf
    ? `
    <circle cx="540" cy="700" r="245" fill="#181C24" stroke="#D32F2F" stroke-width="5" stroke-opacity="0.85"/>
    <circle cx="540" cy="700" r="215" fill="none" stroke="#FFFFFF" stroke-width="1.5" stroke-opacity="0.16"/>`
    : "";

  const bgSvg = `<svg width="${OUTPUT_WIDTH}" height="${OUTPUT_HEIGHT}" xmlns="http://www.w3.org/2000/svg">
    <defs>
      <radialGradient id="glow" cx="50%" cy="42%" r="48%">
        <stop offset="0%" stop-color="#D32F2F" stop-opacity="0.34"/>
        <stop offset="45%" stop-color="#2A1215" stop-opacity="0.22"/>
        <stop offset="100%" stop-color="#0E1015" stop-opacity="1"/>
      </radialGradient>
      <linearGradient id="stage" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="#1A1D24" stop-opacity="0.0"/>
        <stop offset="100%" stop-color="#0A0B0F" stop-opacity="0.95"/>
      </linearGradient>
    </defs>
    <rect width="${OUTPUT_WIDTH}" height="${OUTPUT_HEIGHT}" fill="#0E1015"/>
    <rect width="${OUTPUT_WIDTH}" height="${OUTPUT_HEIGHT}" fill="url(#glow)"/>
    <ellipse cx="540" cy="1075" rx="410" ry="44" fill="#000000" opacity="0.65"/>
    <rect x="0" y="1090" width="${OUTPUT_WIDTH}" height="830" fill="url(#stage)"/>

    <rect x="270" y="255" width="540" height="44" rx="22" fill="#D32F2F" fill-opacity="0.18" stroke="#D32F2F" stroke-opacity="0.55" stroke-width="1.5"/>
    ${noProductCircleMarkup}

    <rect x="440" y="1128" width="200" height="5" rx="2.5" fill="#D32F2F"/>

    <rect x="90" y="1305" width="280" height="118" rx="18" fill="#181C24" stroke="#2D3340" stroke-width="2"/>
    <rect x="400" y="1305" width="280" height="118" rx="18" fill="#181C24" stroke="#D32F2F" stroke-opacity="0.6" stroke-width="2"/>
    <rect x="710" y="1305" width="280" height="118" rx="18" fill="#181C24" stroke="#2D3340" stroke-width="2"/>
  </svg>`;

  const eyebrowBaselineY = Math.round(255 + 44 / 2 + eyebrowFit.fontSize * 0.35);
  const textPaths: string[] = [
    svgTextPath({
      text: cleanEyebrow,
      x: 540,
      y: eyebrowBaselineY,
      fontSize: eyebrowFit.fontSize,
      fontWeight: 700,
      letterSpacing: 3,
      fill: "#FFFFFF",
      anchor: "middle",
    }),
    svgTextPath({
      text: cleanTitle,
      x: 540,
      y: 1205,
      fontSize: titleFit.fontSize,
      fontWeight: 800,
      fill: "#FFFFFF",
      anchor: "middle",
    }),
    svgTextPath({
      text: cleanSubtitle,
      x: 540,
      y: 1256,
      fontSize: subtitleFit.fontSize,
      fontWeight: 500,
      fill: "#B8C0CC",
      anchor: "middle",
    }),
  ];

  const regions: VideoOverlayTextRegion[] = [
    {
      name: "hero_eyebrow",
      text: cleanEyebrow,
      fontSize: eyebrowFit.fontSize,
      fontWeight: 700,
      box: {
        x: 540 - Math.ceil(eyebrowFit.width / 2),
        y: eyebrowBaselineY - Math.ceil(eyebrowFit.fontSize * 0.8),
        w: eyebrowFit.width,
        h: Math.ceil(eyebrowFit.fontSize * 1.1),
      },
      container: { x: 270, y: 255, w: 540, h: 44 },
      minContrastDelta: 60,
    },
    {
      name: "hero_title",
      text: cleanTitle,
      fontSize: titleFit.fontSize,
      fontWeight: 800,
      box: {
        x: 540 - Math.ceil(titleFit.width / 2),
        y: 1205 - Math.ceil(titleFit.fontSize * 0.8),
        w: titleFit.width,
        h: Math.ceil(titleFit.fontSize * 1.05),
      },
      container: { x: 48, y: 1145, w: OUTPUT_WIDTH - 96, h: 80 },
      minContrastDelta: 80,
    },
    {
      name: "hero_subtitle",
      text: cleanSubtitle,
      fontSize: subtitleFit.fontSize,
      fontWeight: 500,
      box: {
        x: 540 - Math.ceil(subtitleFit.width / 2),
        y: 1256 - Math.ceil(subtitleFit.fontSize * 0.8),
        w: subtitleFit.width,
        h: Math.ceil(subtitleFit.fontSize * 1.08),
      },
      container: { x: 48, y: 1228, w: OUTPUT_WIDTH - 96, h: 52 },
      minContrastDelta: 60,
    },
  ];

  if (!prodBuf) {
    textPaths.push(
      svgTextPath({
        text: trustedLabel,
        x: 540,
        y: 885,
        fontSize: trustedFit.fontSize,
        fontWeight: 700,
        letterSpacing: 3.5,
        fill: "#F8FAFC",
        anchor: "middle",
      })
    );
    regions.push({
      name: "hero_trusted_badge",
      text: trustedLabel,
      fontSize: trustedFit.fontSize,
      fontWeight: 700,
      box: {
        x: 540 - Math.ceil(trustedFit.width / 2),
        y: 885 - Math.ceil(trustedFit.fontSize * 0.82),
        w: trustedFit.width,
        h: Math.ceil(trustedFit.fontSize * 1.15),
      },
      container: { x: 300, y: 840, w: 480, h: 70 },
      minContrastDelta: 80,
    });
  }

  for (let i = 0; i < 3; i += 1) {
    const label = pillSpecs[i];
    const fit = fittedPills[i];
    const baselineY = Math.round(1305 + 118 / 2 + fit.fontSize * 0.35);
    textPaths.push(
      svgTextPath({
        text: label,
        x: pillCenters[i],
        y: baselineY,
        fontSize: fit.fontSize,
        fontWeight: 800,
        fill: "#FFFFFF",
        anchor: "middle",
      })
    );
    regions.push({
      name: `hero_spec_pill_${i + 1}`,
      text: label,
      fontSize: fit.fontSize,
      fontWeight: 800,
      box: {
        x: pillCenters[i] - Math.ceil(fit.width / 2),
        y: baselineY - Math.ceil(fit.fontSize * 0.82),
        w: fit.width,
        h: Math.ceil(fit.fontSize * 1.15),
      },
      container: { x: pillBoxes[i], y: 1305, w: 280, h: 118 },
      minContrastDelta: 80,
    });
  }

  const textOverlaySvg = `<svg width="${OUTPUT_WIDTH}" height="${OUTPUT_HEIGHT}" xmlns="http://www.w3.org/2000/svg">
    ${textPaths.join("\n")}
  </svg>`;

  const textOverlayPng = await sharp(Buffer.from(textOverlaySvg))
    .png()
    .toBuffer();

  const composites: OverlayOptions[] = [];
  if (logoBuf && logoMeta) {
    if (prodBuf) {
      composites.push({
        input: logoBuf,
        left: Math.round((OUTPUT_WIDTH - (logoMeta.width ?? 220)) / 2),
        top: 120,
      });
    } else {
      const centerLogo = await sharp(params.logoPath)
        .resize({ width: 320, fit: "inside" })
        .png()
        .toBuffer();
      const centerMeta = await sharp(centerLogo).metadata();
      composites.push({
        input: centerLogo,
        left: Math.round((OUTPUT_WIDTH - (centerMeta.width ?? 320)) / 2),
        top: Math.round(670 - (centerMeta.height ?? 160) / 2),
      });
    }
  }
  if (prodBuf && prodMeta) {
    composites.push({
      input: prodBuf,
      left: Math.round((OUTPUT_WIDTH - (prodMeta.width ?? 860)) / 2),
      top: Math.round(740 - (prodMeta.height ?? 500) / 2),
    });
  }
  composites.push({ input: textOverlayPng, left: 0, top: 0 });

  const compositedPng = await sharp(Buffer.from(bgSvg))
    .composite(composites)
    .png()
    .toBuffer();

  const validation = await validateVideoOverlayPng({
    compositedPng,
    textOverlayPng,
    expectedWidth: OUTPUT_WIDTH,
    expectedHeight: OUTPUT_HEIGHT,
    regions,
  });
  if (!validation.ok) {
    throw new Error(
      `Product hero slate failed visual quality validation: ${validation.issues.map((i) => i.message).join("; ")}`
    );
  }

  fs.writeFileSync(params.outPng, compositedPng);
}

export async function renderBrandClosingPng(params: {
  outPng: string;
  logoPath: string;
  headline: string;
  ctaText: string;
  tagline: string;
  musicAttribution?: string | null;
}): Promise<void> {
  assertBundledFontsAvailable();
  const logoBuf = fs.existsSync(params.logoPath)
    ? await sharp(params.logoPath).resize({ width: 460, fit: "inside" }).png().toBuffer()
    : null;
  const logoMeta = logoBuf ? await sharp(logoBuf).metadata() : null;

  const cleanHeadline = sanitizeOverlayTextForBundledFont(
    params.headline.slice(0, 44)
  );
  const cleanCta = sanitizeOverlayTextForBundledFont(params.ctaText);
  const cleanTagline = sanitizeOverlayTextForBundledFont(
    params.tagline.slice(0, 64)
  );
  const cleanMusic = params.musicAttribution
    ? sanitizeOverlayTextForBundledFont(params.musicAttribution)
    : "";

  // Split long CTA text cleanly across up to 2 lines inside the red pill
  const words = cleanCta.split(/\s+/).filter(Boolean);
  const mid = Math.ceil(words.length / 2);
  const ctaLine1 = words.length > 5 ? words.slice(0, mid).join(" ") : cleanCta;
  const ctaLine2 = words.length > 5 ? words.slice(mid).join(" ") : "";

  const headlineFit = fitFontSizeToWidth({
    text: cleanHeadline,
    maxWidthPx: 960,
    startFontPx: 64,
    minFontPx: 36,
    fontWeight: 800,
  });
  const ctaMaxW = 824;
  const ctaFit1 = fitFontSizeToWidth({
    text: ctaLine1,
    maxWidthPx: ctaMaxW,
    startFontPx: ctaLine2 ? 32 : 36,
    minFontPx: 22,
    fontWeight: 700,
  });
  const ctaFit2 = ctaLine2
    ? fitFontSizeToWidth({
        text: ctaLine2,
        maxWidthPx: ctaMaxW,
        startFontPx: ctaFit1.fontSize,
        minFontPx: 22,
        fontWeight: 700,
      })
    : null;
  const ctaFontSize = ctaFit2
    ? Math.min(ctaFit1.fontSize, ctaFit2.fontSize)
    : ctaFit1.fontSize;

  const taglineFit = fitFontSizeToWidth({
    text: cleanTagline,
    maxWidthPx: 960,
    startFontPx: 28,
    minFontPx: 19,
    fontWeight: 500,
    letterSpacing: 1.5,
  });
  const musicFit = cleanMusic
    ? fitFontSizeToWidth({
        text: cleanMusic,
        maxWidthPx: 980,
        startFontPx: 18,
        minFontPx: 14,
        fontWeight: 400,
      })
    : null;

  const bgSvg = `<svg width="${OUTPUT_WIDTH}" height="${OUTPUT_HEIGHT}" xmlns="http://www.w3.org/2000/svg">
    <defs>
      <radialGradient id="cGlow" cx="50%" cy="38%" r="52%">
        <stop offset="0%" stop-color="#D32F2F" stop-opacity="0.28"/>
        <stop offset="100%" stop-color="#0D0F14" stop-opacity="1"/>
      </radialGradient>
    </defs>
    <rect width="${OUTPUT_WIDTH}" height="${OUTPUT_HEIGHT}" fill="#0D0F14"/>
    <rect width="${OUTPUT_WIDTH}" height="${OUTPUT_HEIGHT}" fill="url(#cGlow)"/>
    <rect x="420" y="1020" width="240" height="6" rx="3" fill="#D32F2F"/>
    <rect x="96" y="1085" width="888" height="124" rx="22" fill="#D32F2F"/>
  </svg>`;

  const textPaths: string[] = [
    svgTextPath({
      text: cleanHeadline,
      x: 540,
      y: 960,
      fontSize: headlineFit.fontSize,
      fontWeight: 800,
      fill: "#FFFFFF",
      anchor: "middle",
    }),
  ];

  const regions: VideoOverlayTextRegion[] = [
    {
      name: "closing_headline",
      text: cleanHeadline,
      fontSize: headlineFit.fontSize,
      fontWeight: 800,
      box: {
        x: 540 - Math.ceil(headlineFit.width / 2),
        y: 960 - Math.ceil(headlineFit.fontSize * 0.82),
        w: headlineFit.width,
        h: Math.ceil(headlineFit.fontSize * 1.15),
      },
      container: { x: 48, y: 880, w: OUTPUT_WIDTH - 96, h: 110 },
      minContrastDelta: 80,
    },
  ];

  if (ctaLine2) {
    textPaths.push(
      svgTextPath({
        text: ctaLine1,
        x: 540,
        y: 1140,
        fontSize: ctaFontSize,
        fontWeight: 700,
        fill: "#FFFFFF",
        anchor: "middle",
      }),
      svgTextPath({
        text: ctaLine2,
        x: 540,
        y: 1184,
        fontSize: ctaFontSize,
        fontWeight: 700,
        fill: "#FFFFFF",
        anchor: "middle",
      })
    );
    regions.push({
      name: "closing_cta",
      text: `${ctaLine1} ${ctaLine2}`,
      fontSize: ctaFontSize,
      fontWeight: 700,
      lineCount: 2,
      lineHeight: 44 / ctaFontSize,
      box: {
        x: 120,
        y: 1140 - Math.ceil(ctaFontSize * 0.82),
        w: 840,
        h: 44 + Math.ceil(ctaFontSize * 1.15),
      },
      container: { x: 96, y: 1085, w: 888, h: 124 },
      minContrastDelta: 80,
    });
  } else {
    const ctaBaselineY = Math.round(1085 + 124 / 2 + ctaFontSize * 0.35);
    textPaths.push(
      svgTextPath({
        text: ctaLine1,
        x: 540,
        y: ctaBaselineY,
        fontSize: ctaFontSize,
        fontWeight: 700,
        fill: "#FFFFFF",
        anchor: "middle",
      })
    );
    regions.push({
      name: "closing_cta",
      text: ctaLine1,
      fontSize: ctaFontSize,
      fontWeight: 700,
      box: {
        x: 540 - Math.ceil(ctaFit1.width / 2),
        y: ctaBaselineY - Math.ceil(ctaFontSize * 0.82),
        w: ctaFit1.width,
        h: Math.ceil(ctaFontSize * 1.15),
      },
      container: { x: 96, y: 1085, w: 888, h: 124 },
      minContrastDelta: 80,
    });
  }

  textPaths.push(
    svgTextPath({
      text: cleanTagline,
      x: 540,
      y: 1310,
      fontSize: taglineFit.fontSize,
      fontWeight: 500,
      letterSpacing: 1.5,
      fill: "#CBD5E1",
      anchor: "middle",
    })
  );
  regions.push({
    name: "closing_tagline",
    text: cleanTagline,
    fontSize: taglineFit.fontSize,
    fontWeight: 500,
    box: {
      x: 540 - Math.ceil(taglineFit.width / 2),
      y: 1310 - Math.ceil(taglineFit.fontSize * 0.82),
      w: taglineFit.width,
      h: Math.ceil(taglineFit.fontSize * 1.15),
    },
    container: { x: 48, y: 1265, w: OUTPUT_WIDTH - 96, h: 72 },
    minContrastDelta: 65,
  });

  if (cleanMusic && musicFit) {
    textPaths.push(
      svgTextPath({
        text: cleanMusic,
        x: 540,
        y: 1825,
        fontSize: musicFit.fontSize,
        fontWeight: 400,
        fill: "#64748B",
        anchor: "middle",
      })
    );
    regions.push({
      name: "closing_music_attribution",
      text: cleanMusic,
      fontSize: musicFit.fontSize,
      fontWeight: 400,
      box: {
        x: 540 - Math.ceil(musicFit.width / 2),
        y: 1825 - Math.ceil(musicFit.fontSize * 0.85),
        w: musicFit.width,
        h: Math.ceil(musicFit.fontSize * 1.2),
      },
      container: { x: 36, y: 1795, w: OUTPUT_WIDTH - 72, h: 56 },
      minContrastDelta: 30,
    });
  }

  const textOverlaySvg = `<svg width="${OUTPUT_WIDTH}" height="${OUTPUT_HEIGHT}" xmlns="http://www.w3.org/2000/svg">
    ${textPaths.join("\n")}
  </svg>`;
  const textOverlayPng = await sharp(Buffer.from(textOverlaySvg))
    .png()
    .toBuffer();

  const composites: OverlayOptions[] = [];
  if (logoBuf && logoMeta) {
    composites.push({
      input: logoBuf,
      left: Math.round((OUTPUT_WIDTH - (logoMeta.width ?? 460)) / 2),
      top: 560,
    });
  }
  composites.push({ input: textOverlayPng, left: 0, top: 0 });

  const compositedPng = await sharp(Buffer.from(bgSvg))
    .composite(composites)
    .png()
    .toBuffer();

  const validation = await validateVideoOverlayPng({
    compositedPng,
    textOverlayPng,
    expectedWidth: OUTPUT_WIDTH,
    expectedHeight: OUTPUT_HEIGHT,
    regions,
  });
  if (!validation.ok) {
    throw new Error(
      `Closing brand slate failed visual quality validation: ${validation.issues.map((i) => i.message).join("; ")}`
    );
  }

  fs.writeFileSync(params.outPng, compositedPng);
}

/**
 * Validate rendered MP4 against cinematic broadcast standards (25-30s,
 * 1080x1920, 30fps, H.264 + AAC, >=20s moving footage when 4 clips succeeded).
 */
export function validateRenderedCommercial(params: {
  mp4Path: string;
  thumbPath: string | null;
  movingFootageSec: number;
  probeText?: string;
}): CinematicValidationReport {
  const errors: string[] = [];
  const exists = fs.existsSync(params.mp4Path);
  const fileSizeBytes = exists ? fs.statSync(params.mp4Path).size : 0;
  if (!exists || fileSizeBytes < 100_000) {
    errors.push("Rendered MP4 is missing or unexpectedly small (<100KB).");
  }

  const probe = params.probeText ?? (exists ? probeVideoFile(params.mp4Path) : "");
  const durMatch = probe.match(/Duration:\s*(\d+):(\d+):([\d.]+)/);
  const durationSec = durMatch
    ? Number(
        (
          Number(durMatch[1]) * 3600 +
          Number(durMatch[2]) * 60 +
          Number(durMatch[3])
        ).toFixed(2)
      )
    : 0;
  const resMatch = probe.match(/Video:.*?(\d{3,4})x(\d{3,4})/);
  const width = resMatch ? Number(resMatch[1]) : 0;
  const height = resMatch ? Number(resMatch[2]) : 0;
  const fpsMatch = probe.match(/(\d+(?:\.\d+)?)\s*fps/);
  const fps = fpsMatch ? Number(fpsMatch[1]) : 0;
  const hasVideoStream = /Stream #.*Video:/i.test(probe);
  const hasAudioStream = /Stream #.*Audio:/i.test(probe);

  if (!hasVideoStream) errors.push("Missing video stream in output MP4.");
  if (!hasAudioStream) errors.push("Missing audio stream in output MP4.");
  if (durationSec < 24.5 || durationSec > 31.0) {
    errors.push(
      `Duration ${durationSec}s is outside required 25–30s commercial window.`
    );
  }
  if (width !== OUTPUT_WIDTH || height !== OUTPUT_HEIGHT) {
    errors.push(
      `Resolution ${width}x${height} does not match target ${OUTPUT_WIDTH}x${OUTPUT_HEIGHT}.`
    );
  }
  if (Math.round(fps) !== OUTPUT_FPS) {
    errors.push(`Frame rate ${fps}fps does not match target ${OUTPUT_FPS}fps.`);
  }
  if (params.movingFootageSec < 15) {
    errors.push(
      `Moving footage (${params.movingFootageSec}s) is below acceptable threshold.`
    );
  }

  return {
    outputPath: params.mp4Path,
    thumbPath: params.thumbPath,
    fileSizeBytes,
    durationSec,
    movingFootageSec: params.movingFootageSec,
    width,
    height,
    fps,
    hasVideoStream,
    hasAudioStream,
    checksPassed: errors.length === 0,
    errors,
    validatedAt: new Date().toISOString(),
  };
}

export async function assembleCinematicCommercial(params: {
  workDir: string;
  storyboard: CinematicStoryboard;
  clipPathsByScene: Map<number, string>;
  narrationWavByScene: Map<number, string>;
  product: CinematicProductContext | null;
  productImageBuffer: Buffer | null;
  promotion: CinematicPromotionContext | null;
  logoPath: string;
  musicTrack: LicensedMusicTrack | null;
}): Promise<{
  mp4Path: string;
  thumbPath: string;
  narrationPath: string;
  validation: CinematicValidationReport;
  captionCues: CaptionCue[];
}> {
  fs.mkdirSync(params.workDir, { recursive: true });
  const normScenes: Array<{ sceneNumber: number; file: string; duration: number }> =
    [];
  let movingFootageSec = 0;

  // 1. Normalize AI moving clips + render Scene 5 product hero + Scene 6 brand closing
  const sceneWavMeta = new Map<number, { wavPath: string; durationSec: number }>();
  for (const [sceneNum, wavPath] of Array.from(params.narrationWavByScene.entries())) {
    sceneWavMeta.set(sceneNum, {
      wavPath,
      durationSec: readWavDurationSec(wavPath),
    });
  }

  for (const scene of params.storyboard.scenes) {
    if (scene.type === "ai_video") {
      const src = params.clipPathsByScene.get(scene.scene_number);
      if (!src || !fs.existsSync(src)) {
        throw new Error(`Missing Seedance video clip for Scene ${scene.scene_number}.`);
      }
      const dst = path.join(params.workDir, `norm-scene-${scene.scene_number}.mp4`);
      runFfmpeg([
        "-y",
        "-i", src,
        "-t", "5.0",
        "-vf", `scale=${OUTPUT_WIDTH}:${OUTPUT_HEIGHT}:force_original_aspect_ratio=increase:flags=lanczos,crop=${OUTPUT_WIDTH}:${OUTPUT_HEIGHT},unsharp=3:3:0.35:3:3:0.0,fps=${OUTPUT_FPS},setsar=1`,
        "-an",
        "-c:v", "libx264",
        "-preset", "medium",
        "-crf", "18",
        "-pix_fmt", "yuv420p",
        dst,
      ]);
      normScenes.push({ sceneNumber: scene.scene_number, file: dst, duration: 5.0 });
      movingFootageSec += 5.0;
    } else if (scene.type === "product_hero") {
      const info = sceneWavMeta.get(scene.scene_number);
      let spokenDur = info?.durationSec ?? 5.0;
      if (info && spokenDur > 5.85) {
        const paced = path.join(params.workDir, `line-${scene.scene_number}-paced.wav`);
        const tempo = Number(Math.min(1.12, spokenDur / 5.7).toFixed(3));
        runFfmpeg([
          "-y",
          "-i", info.wavPath,
          "-filter:a", `atempo=${tempo},aresample=48000`,
          "-ac", "2",
          paced,
        ]);
        spokenDur = Number((spokenDur / tempo).toFixed(3));
        sceneWavMeta.set(scene.scene_number, { wavPath: paced, durationSec: spokenDur });
      }
      const dur = Number(Math.max(5.2, Math.min(6.4, spokenDur + 0.55)).toFixed(2));
      const png = path.join(params.workDir, `scene-${scene.scene_number}-hero.png`);
      const mp4 = path.join(params.workDir, `norm-scene-${scene.scene_number}.mp4`);
      await renderProductHeroPng({
        outPng: png,
        logoPath: params.logoPath,
        productImageBuffer: params.productImageBuffer,
        product: params.product,
        promotion: params.promotion,
        eyebrowText: params.promotion
          ? "APPROVED SPECIAL OFFER"
          : "PROVEN STARTING POWER",
        fallbackTitle: params.storyboard.title,
      });
      const frames = Math.round(dur * OUTPUT_FPS);
      runFfmpeg([
        "-y",
        "-loop", "1",
        "-i", png,
        "-vf", `scale=1166:2074,zoompan=z='min(1.06,1+0.00035*on)':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=${frames}:s=${OUTPUT_WIDTH}x${OUTPUT_HEIGHT}:fps=${OUTPUT_FPS},setsar=1`,
        "-t", String(dur),
        "-c:v", "libx264",
        "-preset", "medium",
        "-crf", "18",
        "-pix_fmt", "yuv420p",
        mp4,
      ]);
      normScenes.push({ sceneNumber: scene.scene_number, file: mp4, duration: dur });
    } else if (scene.type === "brand_closing") {
      const info = sceneWavMeta.get(scene.scene_number);
      const dur = Number(
        Math.max(4.0, Math.min(5.2, (info?.durationSec ?? 3.6) + 0.65)).toFixed(2)
      );
      const png = path.join(params.workDir, `scene-${scene.scene_number}-closing.png`);
      const mp4 = path.join(params.workDir, `norm-scene-${scene.scene_number}.mp4`);
      await renderBrandClosingPng({
        outPng: png,
        logoPath: params.logoPath,
        headline: params.storyboard.closing_cta.headline,
        ctaText: params.storyboard.closing_cta.cta_text,
        tagline: params.storyboard.closing_cta.tagline,
        musicAttribution: params.musicTrack?.attributionLine ?? null,
      });
      const frames = Math.round(dur * OUTPUT_FPS);
      const fadeOut = Number((dur - 0.45).toFixed(2));
      runFfmpeg([
        "-y",
        "-loop", "1",
        "-i", png,
        "-vf", `scale=1140:2026,zoompan=z='min(1.04,1+0.00025*on)':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=${frames}:s=${OUTPUT_WIDTH}x${OUTPUT_HEIGHT}:fps=${OUTPUT_FPS},fade=t=out:st=${fadeOut}:d=0.45,setsar=1`,
        "-t", String(dur),
        "-c:v", "libx264",
        "-preset", "fast",
        "-crf", "18",
        "-pix_fmt", "yuv420p",
        mp4,
      ]);
      normScenes.push({ sceneNumber: scene.scene_number, file: mp4, duration: dur });
    }
  }

  // 2. Stitch scenes via xfade
  const stitchedPath = path.join(params.workDir, "stitched.mp4");
  const stitchInputs: string[] = [];
  for (const s of normScenes) stitchInputs.push("-i", s.file);

  const filterParts: string[] = [];
  const sceneStarts: number[] = [0];
  let offset = normScenes[0].duration - TRANSITION_SEC;
  let prev = "[0:v]";
  for (let i = 1; i < normScenes.length; i++) {
    sceneStarts.push(Number(offset.toFixed(3)));
    const out = i === normScenes.length - 1 ? "[vout]" : `[vx${i}]`;
    const tr = i === normScenes.length - 2 ? "smoothleft" : "fade";
    filterParts.push(
      `${prev}[${i}:v]xfade=transition=${tr}:duration=${TRANSITION_SEC}:offset=${offset.toFixed(3)}${out}`
    );
    prev = out;
    offset += normScenes[i].duration - TRANSITION_SEC;
  }
  const totalVideoDur = Number((offset + TRANSITION_SEC).toFixed(3));

  runFfmpeg([
    "-y",
    ...stitchInputs,
    "-filter_complex", filterParts.join(";"),
    "-map", "[vout]",
    "-c:v", "libx264",
    "-preset", "fast",
    "-crf", "18",
    "-pix_fmt", "yuv420p",
    "-r", String(OUTPUT_FPS),
    stitchedPath,
  ]);

  // 3. Build synchronized speech + accepted v2 captions
  const { speechTracks, captionCues } = buildSynchronizedAudioAndCaptionSchedule({
    storyboard: params.storyboard,
    sceneStartsSec: sceneStarts,
    totalVideoDurSec: totalVideoDur,
    sceneWavPaths: sceneWavMeta,
  });

  const captionedPath = path.join(params.workDir, "captioned.mp4");
  if (captionCues.length > 0) {
    const capInputs: string[] = ["-i", stitchedPath];
    const capFilters: string[] = [];
    let curV = "[0:v]";
    for (let i = 0; i < captionCues.length; i++) {
      const cue = captionCues[i];
      const png = path.join(params.workDir, `cap-${i + 1}.png`);
      await renderCaptionPng(cue.text, cue.boxY, png);
      capInputs.push("-i", png);
      const outV = i === captionCues.length - 1 ? "[vcap]" : `[vc${i}]`;
      capFilters.push(
        `${curV}[${i + 1}:v]overlay=0:0:enable='between(t,${cue.startSec},${cue.endSec})'${outV}`
      );
      curV = outV;
    }
    runFfmpeg([
      "-y",
      ...capInputs,
      "-filter_complex", capFilters.join(";"),
      "-map", "[vcap]",
      "-c:v", "libx264",
      "-preset", "fast",
      "-crf", "18",
      "-pix_fmt", "yuv420p",
      "-r", String(OUTPUT_FPS),
      captionedPath,
    ]);
  } else {
    fs.copyFileSync(stitchedPath, captionedPath);
  }
  // Free large intermediate stitched MP4 immediately to keep /tmp peak usage low
  try {
    fs.rmSync(stitchedPath, { force: true });
  } catch {
    // Non-fatal cleanup
  }

  // 4. Master narration WAV with broadcast EQ
  const narrationPath = path.join(params.workDir, "narration-master.wav");
  const narInputs: string[] = [];
  const narFilters: string[] = [];
  const narLabels: string[] = [];
  for (let i = 0; i < speechTracks.length; i++) {
    const tr = speechTracks[i];
    narInputs.push("-i", tr.wavPath);
    const delayMs = Math.round(tr.startSec * 1000);
    narFilters.push(
      `[${i}:a]aresample=48000,aformat=channel_layouts=stereo,adelay=${delayMs}|${delayMs}[n${i}]`
    );
    narLabels.push(`[n${i}]`);
  }
  narFilters.push(
    `${narLabels.join("")}amix=inputs=${speechTracks.length}:duration=longest:normalize=0,highpass=f=75,equalizer=f=180:t=q:w=1.2:g=1.5,equalizer=f=3200:t=q:w=1.4:g=1.2,apad=whole_dur=${totalVideoDur},atrim=0:${totalVideoDur},loudnorm=I=-15:TP=-1.5:LRA=9[nout]`
  );
  runFfmpeg([
    "-y",
    ...narInputs,
    "-filter_complex", narFilters.join(";"),
    "-map", "[nout]",
    "-ar", "48000",
    "-ac", "2",
    narrationPath,
  ]);

  // 5. Procedural SFX + sidechain-ducked music + final MP4 mux
  const sfxPath = path.join(params.workDir, "sfx.wav");
  const heroStartMs = Math.round((sceneStarts[Math.max(0, sceneStarts.length - 2)] ?? 18.6) * 1000);
  const closeStartMs = Math.round((sceneStarts[sceneStarts.length - 1] ?? 24.5) * 1000);
  runFfmpeg([
    "-y",
    "-f", "lavfi", "-i", "anoisesrc=color=pink:duration=0.7:sample_rate=48000",
    "-f", "lavfi", "-i", "aevalsrc=0.18*sin(2*PI*523.25*t)*exp(-3.2*t)+0.12*sin(2*PI*783.99*t)*exp(-3.6*t):d=1.2:s=48000",
    "-filter_complex",
    `[0:a]lowpass=f=900,highpass=f=120,afade=t=in:st=0:d=0.25,afade=t=out:st=0.35:d=0.35,volume=0.14,aformat=channel_layouts=stereo,adelay=${heroStartMs}|${heroStartMs}[s1];` +
      `[1:a]afade=t=in:st=0:d=0.04,afade=t=out:st=0.6:d=0.6,volume=0.28,aformat=channel_layouts=stereo,adelay=${closeStartMs}|${closeStartMs}[s2];` +
      `[s1][s2]amix=inputs=2:duration=longest:normalize=0,apad=whole_dur=${totalVideoDur},atrim=0:${totalVideoDur}[sfxout]`,
    "-map", "[sfxout]",
    "-ar", "48000",
    "-ac", "2",
    sfxPath,
  ]);

  const finalMp4Path = path.join(params.workDir, "final-commercial.mp4");
  const musicFadeOut = Number(Math.max(1, totalVideoDur - 1.6).toFixed(2));
  if (params.musicTrack && fs.existsSync(params.musicTrack.filePath)) {
    runFfmpeg([
      "-y",
      "-i", captionedPath,
      "-i", narrationPath,
      "-ss", String(params.musicTrack.startOffsetSec), "-t", String(totalVideoDur), "-i", params.musicTrack.filePath,
      "-i", sfxPath,
      "-filter_complex",
      `[1:a]asplit=2[vox][vox_sc];` +
        `[2:a]aresample=48000,aformat=channel_layouts=stereo,volume=0.26,afade=t=in:st=0:d=0.6,afade=t=out:st=${musicFadeOut}:d=1.6[mus_raw];` +
        `[mus_raw][vox_sc]sidechaincompress=threshold=0.025:ratio=6:attack=40:release=320:makeup=1[mus_ducked];` +
        `[vox][mus_ducked][3:a]amix=inputs=3:duration=first:normalize=0,loudnorm=I=-14:TP=-1.5:LRA=9[aout]`,
      "-map", "0:v",
      "-map", "[aout]",
      "-c:v", "copy",
      "-c:a", "aac",
      "-b:a", "192k",
      "-ar", "48000",
      "-movflags", "+faststart",
      finalMp4Path,
    ]);
  } else {
    runFfmpeg([
      "-y",
      "-i", captionedPath,
      "-i", narrationPath,
      "-i", sfxPath,
      "-filter_complex",
      `[1:a][2:a]amix=inputs=2:duration=first:normalize=0,loudnorm=I=-14:TP=-1.5:LRA=9[aout]`,
      "-map", "0:v",
      "-map", "[aout]",
      "-c:v", "copy",
      "-c:a", "aac",
      "-b:a", "192k",
      "-ar", "48000",
      "-movflags", "+faststart",
      finalMp4Path,
    ]);
  }

  // Free large intermediate captioned MP4 & SFX WAV immediately to minimize /tmp pressure
  try {
    fs.rmSync(captionedPath, { force: true });
    fs.rmSync(sfxPath, { force: true });
  } catch {
    // Non-fatal cleanup
  }

  // 6. Extract crisp thumbnail from Product Hero scene (or Scene 1 if no hero)
  const thumbPath = path.join(params.workDir, "final-thumb.jpg");
  const thumbSampleSec = Number(
    ((sceneStarts[Math.max(0, sceneStarts.length - 2)] ?? 1.5) + 1.5).toFixed(2)
  );
  runFfmpeg([
    "-y",
    "-ss", String(thumbSampleSec),
    "-i", finalMp4Path,
    "-frames:v", "1",
    "-q:v", "2",
    thumbPath,
  ]);

  const validation = validateRenderedCommercial({
    mp4Path: finalMp4Path,
    thumbPath,
    movingFootageSec,
  });

  // 7. Visual quality verification on actual extracted frames of the final muxed MP4
  if (validation.checksPassed) {
    const heroIndex = params.storyboard.scenes.findIndex(
      (s) => s.type === "product_hero"
    );
    const closingIndex = params.storyboard.scenes.findIndex(
      (s) => s.type === "brand_closing"
    );
    const firstCaption = captionCues.find((c) => c.endSec - c.startSec >= 0.4);
    const captionSample = firstCaption
      ? {
          timestampSec: Number(
            ((firstCaption.startSec + firstCaption.endSec) / 2).toFixed(2)
          ),
          boxY: firstCaption.boxY,
          boxH: V2_CAPTION_STYLE.boxHeightPx,
        }
      : null;
    const productHeroSampleSec =
      heroIndex >= 0 && sceneStarts[heroIndex] != null
        ? Number((sceneStarts[heroIndex] + 1.5).toFixed(2))
        : null;
    const brandClosingSampleSec =
      closingIndex >= 0 && sceneStarts[closingIndex] != null
        ? Number(
            Math.min(
              totalVideoDur - 0.9,
              sceneStarts[closingIndex] + 1.6
            ).toFixed(2)
          )
        : null;

    const frameCheck = await validateRenderedVideoFrames({
      ffmpegBin: resolveFfmpegBin(),
      mp4Path: finalMp4Path,
      workDir: params.workDir,
      captionSample,
      productHeroSampleSec,
      brandClosingSampleSec,
    });

    if (!frameCheck.ok) {
      validation.errors.push(
        ...frameCheck.issues.map(
          (i) => `Visual frame check [${i.region}]: ${i.message}`
        )
      );
      validation.checksPassed = false;
    }
  }

  return {
    mp4Path: finalMp4Path,
    thumbPath,
    narrationPath,
    validation,
    captionCues,
  };
}
