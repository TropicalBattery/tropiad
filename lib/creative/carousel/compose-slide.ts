import sharp, { type OverlayOptions } from "sharp";

import { composeAdvertisement } from "@/lib/creative/compose";
import type { CarouselSlideBrief } from "@/lib/creative/carousel/types";
import { designTokensFor } from "@/lib/creative/design-tokens";
import {
  assertBundledFontsAvailable,
  fitFontSizeToWidth,
  sanitizeOverlayTextForBundledFont,
  svgTextPath,
  svgTextPathBlock,
} from "@/lib/creative/fonts";
import { shrinkToFit } from "@/lib/creative/text-layout";
import {
  ASPECT_DIMENSIONS,
  type AspectRatio,
  type BrandPalette,
  type LayoutId,
} from "@/lib/creative/types";
import {
  buildExpectedTextRegions,
  validateRenderedArtwork,
} from "@/lib/creative/validate-output";
import {
  renderCarouselNavigationFooterSvg,
  renderTopicIllustrationSvg,
  selectVisualTopic,
} from "@/lib/creative/visual-elements";
import { stripInternalUatMarkers } from "@/lib/live-uat/isolation";

export type ComposeCarouselSlideParams = {
  slide: CarouselSlideBrief;
  /** Total slide count in the carousel for progress dots and swipe indicator. */
  totalSlides?: number;
  brandName?: string;
  brand?: BrandPalette;
  logoBuffer?: Buffer | null;
  productImageBuffer?: Buffer | null;
  productHasTransparency?: boolean;
  layoutId?: LayoutId;
  aspectRatio?: AspectRatio;
  seasonalAccent?: string | null;
  /** Optional AI/lifestyle plate composited under typography (product still Sharp-composited). */
  backgroundImageBuffer?: Buffer | null;
};

function conciseCarouselCopy(text: string, maxChars = 115): string {
  const cleaned = sanitizeOverlayTextForBundledFont(text);
  if (!cleaned || cleaned.length <= maxChars) return cleaned;
  const firstSentence = cleaned.split(/(?<=[.!?])\s+/)[0]?.trim() ?? "";
  if (firstSentence.length >= 20 && firstSentence.length <= maxChars) {
    return firstSentence;
  }
  const cut = cleaned.slice(0, maxChars - 1);
  const lastSpace = cut.lastIndexOf(" ");
  return `${(lastSpace > 36 ? cut.slice(0, lastSpace) : cut).trim()}…`;
}

function resolveCoverBadgeLabel(topicText: string): string {
  const lower = topicText.toLowerCase();
  if (/\b(fleet|commercial|truck|van|logistics|b2b)\b/.test(lower)) {
    return "FLEET GUIDE";
  }
  if (/\b(christmas|grand market|holiday|festive|gift)\b/.test(lower)) {
    return "SEASONAL GUIDE";
  }
  if (/\b(solar|inverter|backup)\b/.test(lower)) {
    return "POWER GUIDE";
  }
  return "QUICK GUIDE";
}

/**
 * Compose a visual-first, brand-consistent carousel slide with varied layout
 * rhythm, topic-matched illustrations/diagrams, progress dots, and a subtle
 * swipe cue on non-final slides.
 *
 * - Retains authentic product photographs via `composeAdvertisement()` when
 *   `productImageBuffer` is supplied.
 * - Uses bundled Roboto `<path>` outlines exclusively (zero OS fonts).
 * - Runs pixel-level `validateRenderedArtwork()` before returning.
 */
export async function composeCarouselSlide(
  params: ComposeCarouselSlideParams
): Promise<{
  buffer: Buffer;
  width: number;
  height: number;
  warnings: string[];
}> {
  assertBundledFontsAvailable();
  const brandName = params.brandName ?? "Tropical Battery";
  const brand: BrandPalette = params.brand ?? {
    primary: "#C8102E",
    secondary: "#111111",
    accent: "#F5C542",
    background: "#1A0A0A",
    textOnDark: "#FFFFFF",
    textOnLight: "#111111",
  };

  const aspectRatio: AspectRatio = params.aspectRatio ?? "1:1";
  const { width, height } = ASPECT_DIMENSIONS[aspectRatio];
  const totalSlides = Math.max(
    params.slide.index + 1,
    params.totalSlides ?? 5
  );
  const showSwipeCue =
    params.slide.role !== "cta" && params.slide.index < totalSlides - 1;

  const headline =
    sanitizeOverlayTextForBundledFont(
      stripInternalUatMarkers(params.slide.headline)
    ) || brandName;
  const supporting = conciseCarouselCopy(
    stripInternalUatMarkers(params.slide.supportingText)
  );
  const cta =
    params.slide.role === "cta"
      ? sanitizeOverlayTextForBundledFont(
          stripInternalUatMarkers(params.slide.ctaText) || "Find a branch"
        )
      : null;

  // 1. Preserve authentic product photography or photographic plates directly via
  //    the main compositor, then add the subtle carousel navigation footer.
  if (params.productImageBuffer || params.backgroundImageBuffer) {
    const layoutId: LayoutId =
      params.layoutId ??
      (params.productImageBuffer
        ? "product_spotlight"
        : params.slide.role === "cta"
          ? "retail_promotion"
          : "lifestyle_awareness");

    const composed = await composeAdvertisement({
      layoutId,
      aspectRatio,
      brand,
      logoBuffer: params.logoBuffer ?? null,
      companyName: brandName,
      text: {
        headline,
        supportingText: supporting || null,
        callToAction: cta,
      },
      product: params.productImageBuffer
        ? {
            buffer: params.productImageBuffer,
            hasTransparency: params.productHasTransparency ?? true,
            mimeType: "image/png",
          }
        : null,
      backgroundImageBuffer: params.backgroundImageBuffer ?? null,
      variationSeed: (params.slide.index + 1) / 10,
      seasonalAccent: params.seasonalAccent ?? brand.accent,
    });

    const navSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="${composed.width}" height="${composed.height}">
      ${renderCarouselNavigationFooterSvg({
        width: composed.width,
        height: composed.height,
        slideIndex: params.slide.index,
        totalSlides,
        primary: brand.primary,
        showSwipeCue,
      })}
    </svg>`;

    const withNav = await sharp(composed.buffer)
      .composite([{ input: Buffer.from(navSvg), left: 0, top: 0 }])
      .jpeg({ quality: 92 })
      .toBuffer();

    const hardErrors = composed.warnings
      .filter((w) => w.severity === "error")
      .map((w) => w.message);

    return {
      buffer: withNav,
      width: composed.width,
      height: composed.height,
      warnings: hardErrors,
    };
  }

  // 2. Visual-first programmatic carousel slide (consistent brand identity +
  //    varied slide rhythm + concept-relevant vector illustrations/diagrams).
  const tokens = designTokensFor(aspectRatio);
  const safeX = tokens.safeLeft;
  const contentW = width - tokens.safeLeft - tokens.safeRight;
  const accent = params.seasonalAccent ?? brand.accent;
  const topicText = [
    headline,
    supporting,
    params.slide.instructions ?? "",
  ].join(" ");
  let topic = selectVisualTopic(topicText);
  // Keep Cover visually distinct from Tip 01 when both mention heat + battery checks.
  if (
    params.slide.role === "intro" &&
    topic === "heat_climate" &&
    /\b(sign|check|tip|guide|battery)\b/i.test(headline)
  ) {
    topic = "battery_health";
  }
  const isOddBody = params.slide.role === "body" && params.slide.index % 2 === 0;

  // Consistent dark architectural base with subtle per-role glow shift
  const glowCx =
    params.slide.role === "intro"
      ? "72%"
      : params.slide.role === "cta"
        ? "50%"
        : isOddBody
          ? "24%"
          : "78%";
  const glowCy = params.slide.role === "cta" ? "36%" : "28%";

  const bgChromeParts: string[] = [
    `<defs>
      <linearGradient id="cbg" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0%" stop-color="#0D1118"/>
        <stop offset="100%" stop-color="#141B27"/>
      </linearGradient>
      <radialGradient id="cglow" cx="${glowCx}" cy="${glowCy}" r="60%">
        <stop offset="0%" stop-color="${brand.primary}" stop-opacity="0.22"/>
        <stop offset="100%" stop-color="#0D1118" stop-opacity="0"/>
      </radialGradient>
    </defs>`,
    `<rect width="${width}" height="${height}" fill="url(#cbg)"/>`,
    `<rect width="${width}" height="${height}" fill="url(#cglow)"/>`,
    // Subtle consistent brand accent rail
    params.slide.role === "body" && isOddBody
      ? `<rect x="0" y="0" width="12" height="${height}" fill="${brand.primary}"/>`
      : `<rect x="0" y="0" width="${width}" height="8" fill="${brand.primary}"/>`,
  ];

  const textParts: string[] = [];
  const footerReserve = Math.round(height * 0.11);

  // Header row: top-left logo (composited below) + top-right slide badge pill
  const badgeText =
    params.slide.role === "intro"
      ? resolveCoverBadgeLabel(topicText)
      : params.slide.role === "cta"
        ? "NEXT STEP"
        : `TIP ${String(params.slide.index).padStart(2, "0")}`;
  const badgeFit = fitFontSizeToWidth({
    text: badgeText,
    maxWidthPx: 220,
    startFontPx: 18,
    minFontPx: 14,
    fontWeight: 700,
    letterSpacing: 2.2,
  });
  const badgePillW = Math.max(132, badgeFit.width + 44);
  const badgePillH = 40;
  const badgePillX = width - tokens.safeRight - badgePillW;
  const badgePillY = tokens.safeTop + 6;
  bgChromeParts.push(
    `<rect x="${badgePillX}" y="${badgePillY}" width="${badgePillW}" height="${badgePillH}" rx="20" fill="${brand.primary}" fill-opacity="0.18" stroke="${brand.primary}" stroke-opacity="0.6" stroke-width="1.5"/>`
  );
  bgChromeParts.push(
    svgTextPath({
      text: badgeText,
      x: badgePillX + badgePillW / 2,
      y: Math.round(badgePillY + badgePillH / 2 + badgeFit.fontSize * 0.35),
      fontSize: badgeFit.fontSize,
      fontWeight: 700,
      letterSpacing: 2.2,
      fill: "#F8FAFC",
      anchor: "middle",
    })
  );

  // Layout geometry varies meaningfully by slide role & index
  const topContentY = tokens.safeTop + tokens.logoMaxHeight + Math.round(height * 0.045);

  let headlineBox: { x: number; y: number; w: number; h: number };
  let headlineBlock: ReturnType<typeof shrinkToFit>;
  let supportingBox: { x: number; y: number; w: number; h: number } | null = null;
  let supportingBlock: ReturnType<typeof shrinkToFit> | null = null;
  let ctaBox: { x: number; y: number; w: number; h: number } | null = null;
  let ctaFontSize: number | null = null;

  if (params.slide.role === "cta") {
    // Centered closing CTA card — clean, high-impact, zero clutter
    const headMaxW = Math.round(contentW * 0.92);
    headlineBlock = shrinkToFit({
      text: headline,
      maxWidth: headMaxW,
      maxHeight: Math.round(height * 0.24),
      fontSize: Math.round(width * 0.064),
      minFontSize: 28,
      lineHeight: 1.1,
      maxLines: 4,
      fontWeight: 800,
      allowEllipsis: false,
    });
    const headY = Math.round(height * 0.31);
    headlineBox = {
      x: Math.round((width - headlineBlock.width) / 2),
      y: headY,
      w: headlineBlock.width,
      h: headlineBlock.height,
    };
    textParts.push(
      svgTextPathBlock({
        x: Math.round(width / 2),
        y: headY + headlineBlock.fontSize,
        lines: headlineBlock.lines,
        fontSize: headlineBlock.fontSize,
        lineHeight: headlineBlock.lineHeight,
        fill: "#FFFFFF",
        fontWeight: 800,
        anchor: "middle",
      })
    );

    const dividerY = headY + headlineBlock.height + Math.round(height * 0.03);
    bgChromeParts.push(
      `<rect x="${Math.round(width / 2) - 80}" y="${dividerY}" width="160" height="5" rx="2.5" fill="${brand.primary}"/>`
    );

    if (supporting) {
      supportingBlock = shrinkToFit({
        text: supporting,
        maxWidth: Math.round(contentW * 0.84),
        maxHeight: Math.round(height * 0.12),
        fontSize: 28,
        minFontSize: 20,
        lineHeight: 1.25,
        maxLines: 2,
        fontWeight: 500,
      });
      const supY = dividerY + Math.round(height * 0.038);
      supportingBox = {
        x: Math.round((width - supportingBlock.width) / 2),
        y: supY,
        w: supportingBlock.width,
        h: supportingBlock.height + 8,
      };
      textParts.push(
        svgTextPathBlock({
          x: Math.round(width / 2),
          y: supY + supportingBlock.fontSize,
          lines: supportingBlock.lines,
          fontSize: supportingBlock.fontSize,
          lineHeight: supportingBlock.lineHeight,
          fill: "#CBD5E1",
          fontWeight: 500,
          anchor: "middle",
        })
      );
    }

    if (cta) {
      const btnW = Math.min(Math.round(contentW * 0.72), 620);
      const btnH = Math.round(height * 0.088);
      const btnX = Math.round((width - btnW) / 2);
      const btnY = Math.round(height * 0.66);
      const fitCta = fitFontSizeToWidth({
        text: cta,
        maxWidthPx: btnW - 56,
        startFontPx: 30,
        minFontPx: 20,
        fontWeight: 700,
      });
      ctaFontSize = fitCta.fontSize;
      ctaBox = { x: btnX, y: btnY, w: btnW, h: btnH };
      bgChromeParts.push(
        `<rect x="${btnX}" y="${btnY}" width="${btnW}" height="${btnH}" rx="20" fill="${brand.primary}"/>`
      );
      textParts.push(
        svgTextPath({
          text: cta,
          x: btnX + btnW / 2,
          y: Math.round(btnY + btnH / 2 + fitCta.fontSize * 0.35),
          fontSize: fitCta.fontSize,
          fontWeight: 700,
          fill: "#FFFFFF",
          anchor: "middle",
        })
      );
    }
  } else if (params.slide.role === "intro") {
    // Cover slide: bold headline + concise subtitle above a generous visual centerpiece
    headlineBlock = shrinkToFit({
      text: headline,
      maxWidth: contentW,
      maxHeight: Math.round(height * 0.22),
      fontSize: Math.round(width * 0.062),
      minFontSize: 28,
      lineHeight: 1.1,
      maxLines: 4,
      fontWeight: 800,
      allowEllipsis: false,
    });
    const headY = topContentY;
    headlineBox = {
      x: safeX,
      y: headY,
      w: headlineBlock.width,
      h: headlineBlock.height,
    };
    textParts.push(
      svgTextPathBlock({
        x: safeX,
        y: headY + headlineBlock.fontSize,
        lines: headlineBlock.lines,
        fontSize: headlineBlock.fontSize,
        lineHeight: headlineBlock.lineHeight,
        fill: "#FFFFFF",
        fontWeight: 800,
        anchor: "start",
      })
    );

    let nextY = headY + headlineBlock.height + Math.round(height * 0.025);
    if (supporting) {
      supportingBlock = shrinkToFit({
        text: supporting,
        maxWidth: Math.round(contentW * 0.92),
        maxHeight: Math.round(height * 0.1),
        fontSize: 26,
        minFontSize: 20,
        lineHeight: 1.24,
        maxLines: 2,
        fontWeight: 500,
      });
      supportingBox = {
        x: safeX,
        y: nextY,
        w: supportingBlock.width,
        h: supportingBlock.height + 8,
      };
      textParts.push(
        svgTextPathBlock({
          x: safeX,
          y: nextY + supportingBlock.fontSize,
          lines: supportingBlock.lines,
          fontSize: supportingBlock.fontSize,
          lineHeight: supportingBlock.lineHeight,
          fill: "#CBD5E1",
          fontWeight: 500,
          anchor: "start",
        })
      );
      nextY = supportingBox.y + supportingBox.h + Math.round(height * 0.032);
    }

    const visualH = Math.max(240, height - footerReserve - nextY - 12);
    bgChromeParts.push(
      renderTopicIllustrationSvg({
        topic,
        box: { x: safeX, y: nextY, w: contentW, h: visualH },
        primary: brand.primary,
        accent,
      })
    );
  } else if (!isOddBody) {
    // Body variant A: Headline top -> Rich Visual Diagram middle -> Concise takeaway card bottom
    headlineBlock = shrinkToFit({
      text: headline,
      maxWidth: contentW,
      maxHeight: Math.round(height * 0.2),
      fontSize: Math.round(width * 0.054),
      minFontSize: 28,
      lineHeight: 1.12,
      maxLines: 4,
      fontWeight: 800,
      allowEllipsis: false,
    });
    const headY = topContentY;
    headlineBox = {
      x: safeX,
      y: headY,
      w: headlineBlock.width,
      h: headlineBlock.height,
    };
    textParts.push(
      svgTextPathBlock({
        x: safeX,
        y: headY + headlineBlock.fontSize,
        lines: headlineBlock.lines,
        fontSize: headlineBlock.fontSize,
        lineHeight: headlineBlock.lineHeight,
        fill: "#FFFFFF",
        fontWeight: 800,
        anchor: "start",
      })
    );

    const visualY = headY + headlineBlock.height + Math.round(height * 0.032);
    const takeawayReserve = supporting ? Math.round(height * 0.13) : 0;
    const visualH = Math.max(
      230,
      height - footerReserve - takeawayReserve - visualY - 24
    );
    bgChromeParts.push(
      renderTopicIllustrationSvg({
        topic,
        box: { x: safeX, y: visualY, w: contentW, h: visualH },
        primary: brand.primary,
        accent,
      })
    );

    if (supporting) {
      const cardY = visualY + visualH + 22;
      const cardH = Math.max(82, height - footerReserve - cardY - 10);
      bgChromeParts.push(
        `<rect x="${safeX}" y="${cardY}" width="${contentW}" height="${cardH}" rx="18" fill="#182030" stroke="#FFFFFF" stroke-opacity="0.1" stroke-width="1.5"/>`,
        `<rect x="${safeX + 18}" y="${cardY + 18}" width="6" height="${cardH - 36}" rx="3" fill="${brand.primary}"/>`
      );
      supportingBlock = shrinkToFit({
        text: supporting,
        maxWidth: contentW - 64,
        maxHeight: cardH - 22,
        fontSize: 25,
        minFontSize: 19,
        lineHeight: 1.24,
        maxLines: 2,
        fontWeight: 500,
      });
      const supY =
        cardY + Math.round((cardH - supportingBlock.height) / 2);
      supportingBox = {
        x: safeX + 40,
        y: supY,
        w: supportingBlock.width,
        h: supportingBlock.height + 6,
      };
      textParts.push(
        svgTextPathBlock({
          x: safeX + 40,
          y: supY + supportingBlock.fontSize,
          lines: supportingBlock.lines,
          fontSize: supportingBlock.fontSize,
          lineHeight: supportingBlock.lineHeight,
          fill: "#E2E8F0",
          fontWeight: 500,
          anchor: "start",
        })
      );
    }
  } else {
    // Body variant B: Visual Diagram upper-mid -> Bold Headline + Concise Takeaway lower-mid
    const visualY = topContentY;
    const visualH = Math.round(height * 0.4);
    bgChromeParts.push(
      renderTopicIllustrationSvg({
        topic,
        box: { x: safeX, y: visualY, w: contentW, h: visualH },
        primary: brand.primary,
        accent,
      })
    );

    const headY = visualY + visualH + Math.round(height * 0.042);
    headlineBlock = shrinkToFit({
      text: headline,
      maxWidth: contentW,
      maxHeight: Math.round(height * 0.2),
      fontSize: Math.round(width * 0.054),
      minFontSize: 28,
      lineHeight: 1.12,
      maxLines: 4,
      fontWeight: 800,
      allowEllipsis: false,
    });
    headlineBox = {
      x: safeX,
      y: headY,
      w: headlineBlock.width,
      h: headlineBlock.height,
    };
    textParts.push(
      svgTextPathBlock({
        x: safeX,
        y: headY + headlineBlock.fontSize,
        lines: headlineBlock.lines,
        fontSize: headlineBlock.fontSize,
        lineHeight: headlineBlock.lineHeight,
        fill: "#FFFFFF",
        fontWeight: 800,
        anchor: "start",
      })
    );

    if (supporting) {
      const supY = headY + headlineBlock.height + Math.round(height * 0.024);
      supportingBlock = shrinkToFit({
        text: supporting,
        maxWidth: Math.round(contentW * 0.94),
        maxHeight: Math.max(54, height - footerReserve - supY - 12),
        fontSize: 25,
        minFontSize: 19,
        lineHeight: 1.24,
        maxLines: 2,
        fontWeight: 500,
      });
      supportingBox = {
        x: safeX,
        y: supY,
        w: supportingBlock.width,
        h: supportingBlock.height + 6,
      };
      textParts.push(
        svgTextPathBlock({
          x: safeX,
          y: supY + supportingBlock.fontSize,
          lines: supportingBlock.lines,
          fontSize: supportingBlock.fontSize,
          lineHeight: supportingBlock.lineHeight,
          fill: "#CBD5E1",
          fontWeight: 500,
          anchor: "start",
        })
      );
    }
  }

  if (headlineBlock.truncated || /…|\.\.\.$/.test(headline.trim())) {
    throw new Error(
      "Composition layout failed validation: Approved artwork headline cannot fit at a readable size — flag for revision instead of truncating with ellipses."
    );
  }

  // Subtle consistent bottom progress dots + swipe indicator
  bgChromeParts.push(
    renderCarouselNavigationFooterSvg({
      width,
      height,
      slideIndex: params.slide.index,
      totalSlides,
      primary: brand.primary,
      showSwipeCue,
    })
  );

  const bgSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">${bgChromeParts.join("\n")}</svg>`;
  const textOverlaySvg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">${textParts.join("\n")}</svg>`;

  const [bgPng, textOverlayPng] = await Promise.all([
    sharp(Buffer.from(bgSvg)).png().toBuffer(),
    sharp(Buffer.from(textOverlaySvg)).png().toBuffer(),
  ]);

  const composites: OverlayOptions[] = [];
  if (params.logoBuffer) {
    const logoFitted = await sharp(params.logoBuffer)
      .resize({
        width: tokens.logoMaxWidth,
        height: tokens.logoMaxHeight,
        fit: "inside",
        withoutEnlargement: false,
      })
      .ensureAlpha()
      .png()
      .toBuffer();
    composites.push({
      input: logoFitted,
      left: tokens.safeLeft,
      top: tokens.safeTop,
    });
  }
  composites.push({ input: textOverlayPng, left: 0, top: 0 });

  const finalBuffer = await sharp(bgPng)
    .composite(composites)
    .jpeg({ quality: 92 })
    .toBuffer();

  // Preserve pixel-level rendering quality validation on every carousel slide
  const outputIssues = await validateRenderedArtwork({
    finalBuffer,
    textOverlayPng,
    expectedWidth: width,
    expectedHeight: height,
    layoutId: params.layoutId ?? "educational_graphic",
    hasProduct: false,
    hasBackgroundImage: true, // Visual illustration/diagram fills the slide canvas
    factsCount: 1,
    textRegions: buildExpectedTextRegions({
      headlineText: headline,
      headlineBox,
      headlineBlock,
      supportingText: supporting || null,
      supportingBox,
      supportingBlock,
      ctaLabel: cta,
      ctaBox,
      ctaFontSize,
    }),
  });

  const hardErrors = outputIssues
    .filter((i) => i.severity === "error")
    .map((i) => i.message);
  if (hardErrors.length > 0) {
    throw new Error(
      `Carousel slide ${params.slide.index + 1} failed visual quality validation: ${hardErrors.join("; ")}`
    );
  }

  return {
    buffer: finalBuffer,
    width,
    height,
    warnings: [],
  };
}
