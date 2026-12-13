import sharp from "sharp";

import { renderBackgroundSvg, type BackgroundStyleId } from "@/lib/creative/backgrounds";
import {
  designTokensFor,
  sanitizePublicCopy,
  stripUnverifiedMarketingClaims,
} from "@/lib/creative/design-tokens";
import {
  assertBundledFontsAvailable,
  svgTextPath,
} from "@/lib/creative/fonts";
import { resolveLayoutGeometry } from "@/lib/creative/layouts";
import { fitInside, trimProductBuffer } from "@/lib/creative/product-trim";
import {
  measureTextWidth,
  shrinkToFit,
  svgTextBlock,
  type RectBox,
} from "@/lib/creative/text-layout";
import {
  validateCompositionLayout,
  type LayoutValidationIssue,
} from "@/lib/creative/validate-layout";
import {
  renderMiniIconSvg,
  selectMiniIconForTip,
} from "@/lib/creative/visual-elements";
import {
  buildExpectedTextRegions,
  validateRenderedArtwork,
} from "@/lib/creative/validate-output";
import type {
  CompositionDocumentOverrides,
  CompositionRequest,
  CompositionResult,
  LayoutId,
} from "@/lib/creative/types";
import type { LayoutGeometry } from "@/lib/creative/layouts";

function wordCount(text: string): number {
  return text.trim().split(/\s+/).filter(Boolean).length;
}

/**
 * Preserve approved artwork headlines. Prefer wrap + shrink in layout;
 * never silently ellipsize marketing headlines here.
 */
function prepareArtworkHeadline(text: string | null): string | null {
  if (!text) return null;
  return text.replace(/\s+/g, " ").trim() || null;
}

function prepareArtworkSupporting(text: string | null): string | null {
  if (!text) return null;
  const trimmed = text.replace(/\s+/g, " ").trim();
  if (!trimmed) return null;
  // Soft length guidance only — shrinkToFit handles fit; do not append ellipsis.
  if (trimmed.length <= 160) return trimmed;
  return trimmed;
}

function shortenArtworkCta(text: string | null): string | null {
  if (!text) return null;
  const trimmed = text.trim();
  if (!trimmed) return null;
  const words = trimmed.split(/\s+/).filter(Boolean);
  if (words.length <= 5) return trimmed;
  return words.slice(0, 5).join(" ");
}

export type ComposeAdvertisementResult = CompositionResult & {
  warnings: LayoutValidationIssue[];
  backgroundStyle: BackgroundStyleId;
  placements: {
    logo: RectBox | null;
    product: RectBox | null;
    headline: RectBox | null;
    supporting: RectBox | null;
    cta: RectBox | null;
    facts: RectBox | null;
  };
  typography: {
    headlineFontSize: number;
    supportingFontSize: number | null;
    ctaFontSize: number | null;
  };
};

function applyDocumentOverrides(
  geometry: LayoutGeometry,
  overrides?: CompositionDocumentOverrides | null
): LayoutGeometry {
  if (!overrides) return geometry;
  return {
    ...geometry,
    logo: overrides.logo ?? geometry.logo,
    product:
      overrides.hideProduct
        ? null
        : overrides.product === undefined
          ? geometry.product
          : overrides.product,
    headline: overrides.headline ?? geometry.headline,
    supporting:
      overrides.hideSupporting
        ? null
        : overrides.supporting === undefined
          ? geometry.supporting
          : overrides.supporting,
    cta:
      overrides.hideCta
        ? null
        : overrides.cta === undefined
          ? geometry.cta
          : overrides.cta,
    factPanel:
      overrides.hideFacts
        ? null
        : overrides.factPanel === undefined
          ? geometry.factPanel
          : overrides.factPanel,
  };
}

/**
 * Soft contact shadow anchored under the product base (not a detached mid-frame oval).
 */
async function groundedShadow(
  productW: number,
  productH: number,
  opacity: number,
  blur: number
): Promise<{ buffer: Buffer; offsetX: number; offsetY: number }> {
  // Wide, shallow ellipse hugged to the footprint — reads as floor contact.
  const shadowW = Math.max(28, Math.round(productW * 0.72));
  const shadowH = Math.max(8, Math.round(productH * 0.035));
  const pad = Math.max(5, Math.round(blur * 0.28));
  const canvasW = shadowW + pad * 2;
  const canvasH = shadowH + pad * 2;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${canvasW}" height="${canvasH}">
    <ellipse cx="${canvasW / 2}" cy="${canvasH * 0.5}" rx="${shadowW / 2}" ry="${shadowH / 2}" fill="black" fill-opacity="${Math.min(0.38, opacity * 0.65)}"/>
  </svg>`;
  const buffer = await sharp(Buffer.from(svg))
    .blur(Math.max(2, Math.round(pad * 0.75)))
    .png()
    .toBuffer();
  return {
    buffer,
    offsetX: Math.round((productW - canvasW) / 2),
    // Overlap the product base slightly so blur reads as contact, not a floating oval.
    offsetY: Math.round(productH - canvasH * 0.38),
  };
}

/** Contrasting plate behind official logo on light backgrounds (logo asset unchanged). */
async function logoContrastPlate(
  logoW: number,
  logoH: number,
  padX: number,
  padY: number
): Promise<Buffer> {
  const w = logoW + padX * 2;
  const h = logoH + padY * 2;
  const rx = Math.round(Math.min(w, h) * 0.18);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}">
    <rect x="0" y="0" width="${w}" height="${h}" rx="${rx}" fill="#0F172A" fill-opacity="0.88"/>
  </svg>`;
  return sharp(Buffer.from(svg)).png().toBuffer();
}

function eduIconsSvg(
  panel: RectBox,
  accent: string,
  primary: string,
  tips: string[],
  canvasWidth: number,
  canvasHeight: number
): { chrome: string; text: string } {
  const items = tips.slice(0, 3);
  const rowH = Math.floor(panel.h / Math.max(1, items.length));
  const iconR = Math.min(22, Math.max(14, Math.round(rowH * 0.28)));
  const textX = panel.x + iconR * 2 + 24;
  const maxTextW = Math.max(
    72,
    Math.min(panel.w - (textX - panel.x) - 20, canvasWidth - textX - 36)
  );
  const chromeParts: string[] = [];
  const textParts: string[] = [];

  items.forEach((tip, i) => {
    const rowTop = panel.y + rowH * i;
    const cardPadY = Math.max(6, Math.round(rowH * 0.08));
    const cardH = Math.max(44, rowH - cardPadY * 2);
    const cy = rowTop + Math.round(rowH * 0.5);
    if (cy > canvasHeight - 8) return;
    const cx = panel.x + iconR + 18;
    const block = shrinkToFit({
      text: tip,
      maxWidth: maxTextW - 16,
      maxHeight: Math.max(28, cardH - 14),
      fontSize: Math.min(24, Math.max(16, Math.round(rowH * 0.27))),
      minFontSize: 14,
      lineHeight: 1.15,
      maxLines: 3,
      fontWeight: 500,
    });

    const badgeFill = i === 0 ? primary : i === 1 ? "#1E293B" : "#182232";
    const badgeStroke = i === 0 ? primary : i === 1 ? accent : "#38BDF8";
    const iconStroke = i === 0 ? "#FFFFFF" : badgeStroke;
    const iconKind = selectMiniIconForTip(tip, i);

    chromeParts.push(
      `<rect x="${panel.x}" y="${rowTop + cardPadY}" width="${panel.w}" height="${cardH}" rx="16" fill="#151C28" fill-opacity="0.9" stroke="#FFFFFF" stroke-opacity="0.1" stroke-width="1.5"/>`,
      `<circle cx="${cx}" cy="${cy}" r="${iconR}" fill="${badgeFill}" stroke="${badgeStroke}" stroke-opacity="0.7" stroke-width="2"/>`,
      renderMiniIconSvg({
        kind: iconKind,
        cx,
        cy,
        r: iconR,
        stroke: iconStroke,
      })
    );

    const textBlockH = block.height;
    const textY = cy - textBlockH / 2 + block.fontSize * 0.85;
    textParts.push(
      svgTextBlock({
        x: textX,
        y: Math.max(rowTop + block.fontSize, textY),
        block,
        fill: "#F8FAFC",
        fontWeight: 500,
      })
    );
  });

  return { chrome: chromeParts.join(""), text: textParts.join("") };
}

export async function composeAdvertisement(
  request: CompositionRequest & {
    facts?: string[];
    backgroundOverride?: BackgroundStyleId;
    /** Optional AI/photoreal plate; product + copy are composited on top. */
    backgroundImageBuffer?: Buffer | null;
  }
): Promise<ComposeAdvertisementResult> {
  // Fail fast if bundled Roboto font assets are missing or unreadable.
  assertBundledFontsAvailable();

  const tokens = designTokensFor(request.aspectRatio);
  let backgroundOverride = request.backgroundOverride;

  const headline =
    prepareArtworkHeadline(
      sanitizePublicCopy(request.text.headline) || request.companyName
    ) || request.companyName;
  const supporting = prepareArtworkSupporting(
    stripUnverifiedMarketingClaims(request.text.supportingText)
  );
  // CTA is optional — never invent a red button when artwork is photography-led.
  let cta = shortenArtworkCta(
    stripUnverifiedMarketingClaims(request.text.callToAction)
  );
  if (!cta) {
    const raw = sanitizePublicCopy(request.text.callToAction);
    if (raw && /free|discount|warrant|certif|special offer/i.test(raw)) {
      cta = null;
    } else {
      cta = shortenArtworkCta(raw);
    }
  }
  const facts = (request.facts ?? [])
    .map((f) => stripUnverifiedMarketingClaims(f))
    .filter((f): f is string => Boolean(f))
    .map((f) => (f.length > 90 ? `${f.slice(0, 87).trim()}…` : f));

  // Pre-trim product so unsafe JPEG mattes can force a light layout before geometry resolves.
  let trimmedProduct: Awaited<ReturnType<typeof trimProductBuffer>> | null = null;
  if (request.product) {
    trimmedProduct = await trimProductBuffer(request.product.buffer, {
      hasTransparency: request.product.hasTransparency,
      mimeType: request.product.mimeType,
    });
    if (
      trimmedProduct.preferLightLayout &&
      !backgroundOverride &&
      !request.backgroundImageBuffer
    ) {
      backgroundOverride = "clean_light_studio";
    }
  }

  const geometry = applyDocumentOverrides(
    resolveLayoutGeometry({
      layoutId: request.layoutId,
      aspectRatio: request.aspectRatio,
      variationSeed: request.variationSeed,
      backgroundOverride,
      hasProduct: Boolean(request.product) && !request.documentOverrides?.hideProduct,
      hasPhotographicBackground: Boolean(request.backgroundImageBuffer),
    }),
    request.documentOverrides
  );
  const { width, height } = geometry.canvas;

  const plateBuffer = request.backgroundImageBuffer
    ? await sharp(request.backgroundImageBuffer)
        .resize({ width, height, fit: "cover", position: "centre" })
        .jpeg({ quality: 92 })
        .toBuffer()
    : null;

  // Sample plate luminance so white headlines are not placed on bright regions.
  let plateIsLight = false;
  if (plateBuffer) {
    const stats = await sharp(plateBuffer)
      .resize(32, 32, { fit: "fill" })
      .removeAlpha()
      .raw()
      .toBuffer();
    let sum = 0;
    for (let i = 0; i < stats.length; i += 3) {
      sum += 0.2126 * stats[i] + 0.7152 * stats[i + 1] + 0.0722 * stats[i + 2];
    }
    plateIsLight = sum / (stats.length / 3) > 165;
  }

  const textOnLight = plateBuffer
    ? plateIsLight
    : Boolean(geometry.textOnLight);
  const textFill = textOnLight ? "#111111" : "#FFFFFF";
  const mutedFill = textOnLight ? "#374151" : "rgba(255,255,255,0.92)";

  const background =
    plateBuffer ??
    renderBackgroundSvg({
      width,
      height,
      style: geometry.backgroundStyle,
      primary: request.brand.primary,
      secondary: request.brand.secondary,
      accent: request.brand.accent,
      seasonalAccent: request.seasonalAccent,
    });

  const composites: Array<{ input: Buffer; left: number; top: number }> = [];

  // Smooth full-width scrims for readable photo overlays — never a hard mid-frame vertical box.
  if (plateBuffer) {
    const lifestyle = request.layoutId === "lifestyle_awareness";
    if (lifestyle) {
      const hx = geometry.headline.x + geometry.headline.w * 0.35;
      const hy = geometry.headline.y + geometry.headline.h * 0.45;
      const scrimSvg = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
        <defs>
          <radialGradient id="copyGlow" cx="${(hx / width) * 100}%" cy="${(hy / height) * 100}%" r="44%">
            <stop offset="0%" stop-color="#000000" stop-opacity="0.48"/>
            <stop offset="55%" stop-color="#000000" stop-opacity="0.18"/>
            <stop offset="100%" stop-color="#000000" stop-opacity="0"/>
          </radialGradient>
          <radialGradient id="logoGlow" cx="88%" cy="92%" r="22%">
            <stop offset="0%" stop-color="#000000" stop-opacity="0.35"/>
            <stop offset="100%" stop-color="#000000" stop-opacity="0"/>
          </radialGradient>
        </defs>
        <rect width="100%" height="100%" fill="url(#copyGlow)"/>
        <rect width="100%" height="100%" fill="url(#logoGlow)"/>
      </svg>`);
      composites.push({
        input: await sharp(scrimSvg).png().toBuffer(),
        left: 0,
        top: 0,
      });
    } else if (
      request.layoutId === "product_spotlight" &&
      request.product &&
      plateIsLight &&
      geometry.supporting
    ) {
      // Solid cream copy column — covers mid-plate props (keys) under copy entirely.
      // Soft left edge only so the product seam does not hard-cut.
      const panelX = Math.max(0, Math.round(width * 0.48));
      const panelW = width - panelX;
      const panelY = Math.max(0, geometry.headline.y - 48);
      const panelH = height - panelY;
      const panelSvg = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
        <defs>
          <linearGradient id="copyFade" x1="0" y1="0" x2="1" y2="0">
            <stop offset="0%" stop-color="#F3E8D8" stop-opacity="0"/>
            <stop offset="6%" stop-color="#F3E8D8" stop-opacity="1"/>
            <stop offset="100%" stop-color="#F7F0E4" stop-opacity="1"/>
          </linearGradient>
        </defs>
        <rect x="${panelX}" y="${panelY}" width="${panelW}" height="${panelH}" fill="url(#copyFade)"/>
      </svg>`);
      composites.push({
        input: await sharp(panelSvg).png().toBuffer(),
        left: 0,
        top: 0,
      });
    } else {
      const scrimColor = plateIsLight ? "#ffffff" : "#000000";
      const copyBottom =
        (geometry.supporting
          ? geometry.supporting.y + geometry.supporting.h
          : geometry.headline.y + geometry.headline.h) + 64;
      const topBandH = Math.min(
        Math.round(height * 0.58),
        Math.max(Math.round(height * 0.34), copyBottom)
      );
      const bottomBandH = Math.round(height * 0.24);
      const sideScrim =
        geometry.photoOverlayMode && request.aspectRatio === "16:9"
          ? `<linearGradient id="sideScrim" x1="0" y1="0" x2="1" y2="0">
               <stop offset="0%" stop-color="${scrimColor}" stop-opacity="${plateIsLight ? 0.68 : 0.62}"/>
               <stop offset="52%" stop-color="${scrimColor}" stop-opacity="${plateIsLight ? 0.32 : 0.32}"/>
               <stop offset="82%" stop-color="${scrimColor}" stop-opacity="0"/>
             </linearGradient>`
          : "";
      const sideRect = sideScrim
        ? `<rect x="0" y="0" width="${width}" height="${height}" fill="url(#sideScrim)"/>`
        : "";
      const scrimSvg = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
        <defs>
          <linearGradient id="topScrim" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stop-color="${scrimColor}" stop-opacity="${plateIsLight ? 0.72 : 0.64}"/>
            <stop offset="58%" stop-color="${scrimColor}" stop-opacity="${plateIsLight ? 0.36 : 0.34}"/>
            <stop offset="100%" stop-color="${scrimColor}" stop-opacity="0"/>
          </linearGradient>
          <linearGradient id="bottomScrim" x1="0" y1="1" x2="0" y2="0">
            <stop offset="0%" stop-color="${scrimColor}" stop-opacity="${plateIsLight ? 0.52 : 0.52}"/>
            <stop offset="65%" stop-color="${scrimColor}" stop-opacity="${plateIsLight ? 0.18 : 0.18}"/>
            <stop offset="100%" stop-color="${scrimColor}" stop-opacity="0"/>
          </linearGradient>
          ${sideScrim}
        </defs>
        ${sideRect}
        <rect x="0" y="0" width="${width}" height="${topBandH}" fill="url(#topScrim)"/>
        <rect x="0" y="${height - bottomBandH}" width="${width}" height="${bottomBandH}" fill="url(#bottomScrim)"/>
      </svg>`);
      composites.push({
        input: await sharp(scrimSvg).png().toBuffer(),
        left: 0,
        top: 0,
      });
    }
  }

  let productBox: RectBox | null = null;
  let productScaleRatio: number | null = null;
  let paddingRatio: number | null = null;
  let productTrimSucceeded = false;

  if (
    request.product &&
    geometry.product &&
    trimmedProduct &&
    !request.documentOverrides?.hideProduct
  ) {
    productTrimSucceeded = trimmedProduct.trimmed;
    paddingRatio = trimmedProduct.paddingRatio;

    // Fill most of the reserved product slot while preserving aspect ratio.
    const fittedSize = fitInside(
      trimmedProduct.width,
      trimmedProduct.height,
      Math.round(geometry.product.w * 0.95),
      Math.round(geometry.product.h * 0.95)
    );

    let productPng = await sharp(trimmedProduct.buffer)
      .resize({
        width: fittedSize.width,
        height: fittedSize.height,
        fit: "fill", // fittedSize already preserves source proportions
      })
      .png()
      .toBuffer();

    // Intentional light product card when matte removal was unsafe (keeps white studio JPEG readable).
    if (
      trimmedProduct.preferLightLayout &&
      request.product.hasTransparency === false &&
      request.layoutId !== "retail_promotion"
    ) {
      const pad = 14;
      const panelW = fittedSize.width + pad * 2;
      const panelH = fittedSize.height + pad * 2;
      const panel = await sharp({
        create: {
          width: panelW,
          height: panelH,
          channels: 4,
          background: { r: 250, g: 250, b: 250, alpha: 0.98 },
        },
      })
        .png()
        .toBuffer();
      productPng = await sharp(panel)
        .composite([{ input: productPng, left: pad, top: pad }])
        .png()
        .toBuffer();
    }

    const meta = await sharp(productPng).metadata();
    let fw = meta.width ?? fittedSize.width;
    let fh = meta.height ?? fittedSize.height;
    let left = geometry.product.x + Math.round((geometry.product.w - fw) / 2);
    let top = geometry.product.y + Math.round((geometry.product.h - fh) / 2);
    // Keep stacked layouts (e.g. seasonal) from colliding with the headline band.
    const headlineBottom =
      geometry.headline.y + Math.round(geometry.headline.h * 0.85) + tokens.gutter;
    if (top < headlineBottom && geometry.layoutId === "seasonal_campaign") {
      top = headlineBottom;
    }
    // Keep product fully inside the canvas after panel padding / slot overshoot.
    const maxW = Math.max(32, width - tokens.gutter);
    const maxH = Math.max(32, height - tokens.gutter);
    if (
      fw > maxW ||
      fh > maxH ||
      left < 0 ||
      top < 0 ||
      left + fw > width ||
      top + fh > height
    ) {
      const roomW = Math.max(32, Math.min(maxW, geometry.product.w));
      const roomH = Math.max(
        32,
        Math.min(maxH, height - Math.max(top, tokens.gutter) - tokens.gutter)
      );
      const clamped = fitInside(fw, fh, roomW, roomH);
      productPng = await sharp(productPng)
        .resize({ width: clamped.width, height: clamped.height, fit: "fill" })
        .png()
        .toBuffer();
      fw = clamped.width;
      fh = clamped.height;
      left = geometry.product.x + Math.round((geometry.product.w - fw) / 2);
      top = geometry.product.y + Math.round((geometry.product.h - fh) / 2);
      if (top < headlineBottom && geometry.layoutId === "seasonal_campaign") {
        top = headlineBottom;
      }
      left = Math.max(0, Math.min(left, width - fw));
      top = Math.max(0, Math.min(top, height - fh));
    }
    productBox = { x: left, y: top, w: fw, h: fh };
    productScaleRatio = Math.max(fw / width, fh / height);

    const shadow = await groundedShadow(
      fw,
      fh,
      tokens.shadowOpacity * 0.85,
      tokens.shadowBlur
    );
    composites.push({
      input: shadow.buffer,
      left: Math.max(0, left + shadow.offsetX),
      top: Math.max(0, top + shadow.offsetY),
    });
    composites.push({ input: productPng, left, top });
  }

  let logoBox: RectBox | null = null;
  if (request.logoBuffer && !request.documentOverrides?.hideLogo) {
    const logoFitted = await sharp(request.logoBuffer)
      .resize({
        width: geometry.logo.w,
        height: geometry.logo.h,
        fit: "inside",
        withoutEnlargement: false,
      })
      .ensureAlpha()
      .png()
      .toBuffer();
    const lm = await sharp(logoFitted).metadata();
    const lw = lm.width ?? geometry.logo.w;
    const lh = lm.height ?? geometry.logo.h;

    if (textOnLight) {
      const padX = Math.round(lw * 0.16);
      const padY = Math.round(lh * 0.22);
      const plate = await logoContrastPlate(lw, lh, padX, padY);
      const plateMeta = await sharp(plate).metadata();
      const pw = plateMeta.width ?? lw + padX * 2;
      const ph = plateMeta.height ?? lh + padY * 2;
      logoBox = { x: geometry.logo.x, y: geometry.logo.y, w: pw, h: ph };
      composites.push({
        input: plate,
        left: geometry.logo.x,
        top: geometry.logo.y,
      });
      composites.push({
        input: logoFitted,
        left: geometry.logo.x + padX,
        top: geometry.logo.y + padY,
      });
    } else {
      logoBox = { x: geometry.logo.x, y: geometry.logo.y, w: lw, h: lh };
      composites.push({
        input: logoFitted,
        left: geometry.logo.x,
        top: geometry.logo.y,
      });
    }
  }

  // Exhaust reasonable text wrapping, readable font sizing (>= tokens.minHeadlineSize),
  // and expanded/compatible layout regions before failing on headline truncation.
  const baseHeadlineFont =
    request.documentOverrides?.headlineFontSize ??
    (request.layoutId === "educational_graphic"
      ? Math.max(tokens.headlineSize, 56)
      : tokens.headlineSize);
  const baseMaxLines = request.aspectRatio === "9:16" ? 5 : 4;
  const fullSafeW = width - tokens.safeLeft - tokens.safeRight;

  type HeadlineFitCandidate = {
    rect: RectBox;
    maxLines: number;
    lineHeight: number;
  };

  const headlineCandidates: HeadlineFitCandidate[] = [
    {
      rect: { ...geometry.headline },
      maxLines: baseMaxLines,
      lineHeight: tokens.headlineLineHeight,
    },
    {
      rect: {
        x: geometry.headline.x,
        y: geometry.headline.y,
        w: geometry.headline.w,
        h: Math.min(
          Math.round(height * 0.32),
          Math.max(geometry.headline.h, Math.round(height * 0.28))
        ),
      },
      maxLines: Math.min(6, baseMaxLines + 1),
      lineHeight: Math.max(1.06, tokens.headlineLineHeight - 0.04),
    },
  ];

  // If there is no side-by-side product column blocking the headline band,
  // allow expanding across the full safe width and slightly higher band.
  const canUseFullWidthHeadline =
    !request.product ||
    !geometry.product ||
    geometry.headline.y + geometry.headline.h <= geometry.product.y + 8 ||
    geometry.headline.y >= geometry.product.y + geometry.product.h - 8;

  if (canUseFullWidthHeadline && geometry.headline.w < fullSafeW) {
    headlineCandidates.push({
      rect: {
        x: tokens.safeLeft,
        y: geometry.headline.y,
        w: fullSafeW,
        h: Math.min(
          Math.round(height * 0.34),
          Math.max(geometry.headline.h, Math.round(height * 0.3))
        ),
      },
      maxLines: 6,
      lineHeight: 1.06,
    });
  } else if (request.product && geometry.product && geometry.headline.w < fullSafeW * 0.72) {
    // Compatible layout alternative for narrow product-column headlines:
    // use a wider upper band above the logo/product midpoint if room permits.
    const topBandY = Math.max(
      tokens.safeTop + (logoBox ? logoBox.h + Math.round(tokens.gutter * 0.7) : 0),
      Math.min(geometry.headline.y, Math.round(height * 0.16))
    );
    const maxBandBottom = Math.max(
      topBandY + Math.round(height * 0.22),
      geometry.product.y - tokens.gutter
    );
    if (maxBandBottom - topBandY >= Math.round(height * 0.18)) {
      headlineCandidates.push({
        rect: {
          x: tokens.safeLeft,
          y: topBandY,
          w: fullSafeW,
          h: Math.min(Math.round(height * 0.3), maxBandBottom - topBandY),
        },
        maxLines: 5,
        lineHeight: 1.06,
      });
    }
  }

  let activeHeadlineRect: RectBox = headlineCandidates[0]!.rect;
  let headlineBlock = shrinkToFit({
    text: headline,
    maxWidth: activeHeadlineRect.w,
    maxHeight: activeHeadlineRect.h,
    fontSize: baseHeadlineFont,
    minFontSize: tokens.minHeadlineSize,
    lineHeight: headlineCandidates[0]!.lineHeight,
    maxLines: headlineCandidates[0]!.maxLines,
    fontWeight: 800,
    allowEllipsis: false,
  });

  if (
    headlineBlock.truncated ||
    headlineBlock.height > activeHeadlineRect.h ||
    headlineBlock.width > activeHeadlineRect.w
  ) {
    for (const candidate of headlineCandidates.slice(1)) {
      const attempt = shrinkToFit({
        text: headline,
        maxWidth: candidate.rect.w,
        maxHeight: candidate.rect.h,
        fontSize: baseHeadlineFont,
        minFontSize: tokens.minHeadlineSize,
        lineHeight: candidate.lineHeight,
        maxLines: candidate.maxLines,
        fontWeight: 800,
        allowEllipsis: false,
      });
      if (
        !attempt.truncated &&
        attempt.height <= candidate.rect.h &&
        attempt.width <= candidate.rect.w
      ) {
        headlineBlock = attempt;
        activeHeadlineRect = candidate.rect;
        break;
      }
    }
  }

  if (headlineBlock.truncated) {
    console.warn(
      `[compose] Headline cannot fit at readable size without truncation: "${headline}"`
    );
  }

  const headlineBox: RectBox = {
    x: activeHeadlineRect.x,
    y: activeHeadlineRect.y,
    w: Math.min(headlineBlock.width, activeHeadlineRect.w),
    h: headlineBlock.height,
  };

  const supportingMaxH =
    geometry.layoutId === "technical_highlight" && geometry.factPanel
      ? Math.min(
          (geometry.supporting ?? geometry.headline).h,
          Math.round(geometry.factPanel.h * 0.85)
        )
      : (geometry.supporting ?? geometry.headline).h;

  const eduBoost = geometry.layoutId === "educational_graphic";
  const supportingBlock = supporting && !request.documentOverrides?.hideSupporting
    ? shrinkToFit({
        text: supporting,
        maxWidth: (geometry.supporting ?? geometry.headline).w,
        maxHeight: supportingMaxH,
        fontSize:
          request.documentOverrides?.supportingFontSize ??
          (eduBoost
            ? Math.max(tokens.supportingSize, 24)
            : tokens.supportingSize),
        minFontSize: eduBoost
          ? Math.max(tokens.minSupportingSize, 20)
          : tokens.minSupportingSize,
        lineHeight: tokens.supportingLineHeight,
        maxLines:
          geometry.layoutId === "technical_highlight" && facts.length > 0 ? 2 : 3,
        fontWeight: 500,
      })
    : null;

  // Stack supporting cleanly beneath the measured headline (compact gap on photo overlays).
  const stackedSupportingY =
    headlineBox.y +
    headlineBox.h +
    (geometry.photoOverlayMode ? Math.round(tokens.gutter * 0.55) : tokens.gutter);
  const slotSupportingY = geometry.supporting?.y ?? stackedSupportingY;
  const supportingY = geometry.photoOverlayMode
    ? stackedSupportingY
    : Math.max(slotSupportingY, stackedSupportingY);
  const supportingBox: RectBox | null =
    supportingBlock && geometry.supporting
      ? {
          x: geometry.supporting.x,
          y: supportingY,
          w: Math.min(supportingBlock.width, geometry.supporting.w),
          // Include descender slack so stacked facts clear glyph bottoms.
          h:
            supportingBlock.height +
            Math.round(supportingBlock.fontSize * 0.28),
        }
      : null;

  const factLineH = Math.round(tokens.factSize * 1.75);
  const visibleFacts = facts.slice(0, 3);

  let factsBox: RectBox | null = null;
  if (geometry.factPanel && visibleFacts.length > 0) {
    if (geometry.layoutId === "educational_graphic") {
      const factsY = supportingBox
        ? supportingBox.y + supportingBox.h + tokens.gutter
        : geometry.factPanel.y;
      const reserveCta =
        cta && geometry.cta ? Math.round(height * 0.1) : tokens.safeBottom;
      const availableH = Math.max(
        64,
        height - reserveCta - factsY - tokens.gutter
      );
      factsBox = {
        x: geometry.factPanel.x,
        y: factsY,
        w: Math.min(
          geometry.factPanel.w,
          width - geometry.factPanel.x - tokens.safeRight
        ),
        h: Math.min(
          geometry.factPanel.h,
          availableH,
          height - factsY - tokens.safeBottom
        ),
      };
    } else {
      const factsY = supportingBox
        ? supportingBox.y + supportingBox.h + Math.max(tokens.gutter + 8, 28)
        : geometry.factPanel.y;
      const factsH = Math.min(
        visibleFacts.length * factLineH,
        height - factsY - tokens.safeBottom
      );
      factsBox = {
        x: geometry.factPanel.x,
        y: factsY,
        w: Math.min(
          geometry.factPanel.w,
          width - geometry.factPanel.x - tokens.safeRight
        ),
        h: Math.max(0, factsH),
      };
    }
  }

  const ctaLabel = cta;
  let ctaFontSize = request.documentOverrides?.ctaFontSize ?? tokens.ctaSize;
  let ctaBox: RectBox | null = null;
  let ctaTextWidth = 0;
  if (ctaLabel && geometry.cta) {
    const maxCtaW = geometry.cta.w;
    while (
      measureTextWidth(ctaLabel, ctaFontSize, 700) + tokens.ctaPadX * 2 >
        maxCtaW &&
      ctaFontSize > Math.max(14, tokens.minSupportingSize)
    ) {
      ctaFontSize -= 1;
    }
    ctaTextWidth = measureTextWidth(ctaLabel, ctaFontSize, 700);
    const ctaW = Math.min(
      maxCtaW,
      Math.max(ctaTextWidth + tokens.ctaPadX * 2, Math.round(maxCtaW * 0.35))
    );
    const ctaH = Math.max(
      geometry.cta.h,
      ctaFontSize + tokens.ctaPadY * 2 + 6
    );
    const stackBottom = factsBox
      ? factsBox.y + factsBox.h + tokens.gutter
      : supportingBox
        ? supportingBox.y + supportingBox.h + tokens.gutter
        : headlineBox.y + headlineBox.h + tokens.gutter;
    let resolvedCtaY = Math.max(
      geometry.cta.y,
      Math.min(stackBottom, height - tokens.safeBottom - ctaH)
    );
    if (factsBox && resolvedCtaY < factsBox.y + factsBox.h + 4) {
      resolvedCtaY = Math.min(
        Math.max(stackBottom, geometry.cta.y),
        height - tokens.safeBottom - ctaH
      );
    }
    ctaBox = {
      x: geometry.cta.x,
      y: resolvedCtaY,
      w: ctaW,
      h: ctaH,
    };
  }

  // Validate pre-render layout, glyph coverage, and visual-asset completeness.
  const preRenderIssues = validateCompositionLayout({
    geometry,
    tokens,
    placements: {
      logo: logoBox,
      product: productBox,
      headline: headlineBox,
      supporting: supportingBox,
      cta: ctaBox,
      facts: factsBox,
    },
    headlineText: headline,
    supportingText: supporting,
    callToAction: ctaLabel,
    facts: visibleFacts,
    headlineBlock,
    supportingBlock,
    productScaleRatio,
    paddingRatio: productTrimSucceeded ? 0 : paddingRatio,
    hasLogo: Boolean(request.logoBuffer),
    hasBackgroundImage: Boolean(plateBuffer),
    hasProduct: Boolean(request.product),
    ctaTextWidth: ctaBox ? ctaTextWidth : null,
    ctaFontSize: ctaBox ? ctaFontSize : null,
    headlineWordCount: wordCount(headline),
  });

  for (const issue of preRenderIssues) {
    console.warn(`[compose] ${issue.severity}: ${issue.message}`);
  }

  const preRenderBlocking = preRenderIssues.filter((w) => w.severity === "error");
  if (preRenderBlocking.length > 0) {
    throw new Error(
      `Composition layout failed validation: ${preRenderBlocking
        .map((b) => b.message)
        .join("; ")}`
    );
  }

  // Build pure-vector SVG overlays using bundled Roboto <path> outlines.
  // Separate chrome (CTA pill rect, edu icons) from text paths so post-render
  // validation can inspect exact rendered glyph height, coverage, and contrast.
  const logoFallbackPath =
    !request.logoBuffer && !request.documentOverrides?.hideLogo
      ? svgTextPath({
          text: request.companyName,
          x: geometry.logo.x,
          y: geometry.logo.y + Math.round(geometry.logo.h * 0.7),
          fontSize: Math.round(tokens.supportingSize * 1.15),
          fontWeight: 800,
          fill: textFill,
        })
      : "";

  const headlinePath = request.documentOverrides?.hideHeadline
    ? ""
    : svgTextBlock({
        x: headlineBox.x,
        y: headlineBox.y + headlineBlock.fontSize,
        block: headlineBlock,
        fill: textFill,
        fontWeight: 800,
        shadowOnLightText: Boolean(plateBuffer),
      });

  const supportingPath =
    supportingBlock && supportingBox && !request.documentOverrides?.hideSupporting
      ? svgTextBlock({
          x: supportingBox.x,
          y: supportingBox.y + supportingBlock.fontSize,
          block: supportingBlock,
          fill: mutedFill,
          fontWeight: 500,
          shadowOnLightText: false,
        })
      : "";

  const ctaChrome =
    ctaBox && ctaLabel
      ? `<rect x="${ctaBox.x}" y="${ctaBox.y}" width="${ctaBox.w}" height="${ctaBox.h}" rx="${Math.round(ctaBox.h / 2)}" fill="${request.brand.primary}"/>`
      : "";

  const ctaTextPath =
    ctaBox && ctaLabel
      ? svgTextPath({
          text: ctaLabel,
          x: ctaBox.x + ctaBox.w / 2,
          y: ctaBox.y + ctaBox.h / 2 + ctaFontSize * 0.35,
          fontSize: ctaFontSize,
          fontWeight: 700,
          fill: "#FFFFFF",
          anchor: "middle",
        })
      : "";

  let factsChrome = "";
  let factsTextPath = "";
  if (
    geometry.layoutId === "educational_graphic" &&
    factsBox &&
    visibleFacts.length
  ) {
    const edu = eduIconsSvg(
      factsBox,
      request.brand.accent,
      request.brand.primary,
      visibleFacts,
      width,
      height
    );
    factsChrome = edu.chrome;
    factsTextPath = edu.text;
  } else if (factsBox && visibleFacts.length) {
    factsTextPath = visibleFacts
      .map((fact, i) => {
        const block = shrinkToFit({
          text: `• ${fact}`,
          maxWidth: factsBox!.w,
          maxHeight: factLineH,
          fontSize: tokens.factSize,
          minFontSize: Math.max(12, tokens.minSupportingSize - 2),
          lineHeight: 1.15,
          maxLines: 2,
          fontWeight: 500,
        });
        const y =
          factsBox!.y +
          block.fontSize +
          i * Math.max(factLineH, block.height + 6);
        if (y > height - tokens.safeBottom) return "";
        return svgTextBlock({
          x: factsBox!.x,
          y,
          block,
          fill: mutedFill,
          fontWeight: 500,
        });
      })
      .join("");
  }

  const chromeSvg =
    ctaChrome || factsChrome
      ? Buffer.from(
          `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">${factsChrome}${ctaChrome}</svg>`
        )
      : null;

  const textSvg = Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
      ${logoFallbackPath}
      ${headlinePath}
      ${supportingPath}
      ${factsTextPath}
      ${ctaTextPath}
    </svg>`
  );

  const textOverlayPng = await sharp(textSvg)
    .png({ compressionLevel: 1 })
    .toBuffer();

  if (chromeSvg) {
    composites.push({ input: chromeSvg, left: 0, top: 0 });
  }
  composites.push({ input: textOverlayPng, left: 0, top: 0 });

  const buffer = await sharp(background)
    .composite(composites)
    .jpeg({ quality: 92, mozjpeg: true })
    .toBuffer();

  // Post-render pixel-level artwork quality validation (glyph presence, scale,
  // contrast, output integrity, and empty-canvas rejection).
  const postRenderIssues = await validateRenderedArtwork({
    finalBuffer: buffer,
    textOverlayPng,
    expectedWidth: width,
    expectedHeight: height,
    layoutId: geometry.layoutId,
    hasProduct: Boolean(request.product),
    hasBackgroundImage: Boolean(plateBuffer),
    factsCount: visibleFacts.length,
    textRegions: buildExpectedTextRegions({
      headlineText: headline,
      headlineBox,
      headlineBlock,
      supportingText: supporting,
      supportingBox,
      supportingBlock,
      ctaLabel,
      ctaBox,
      ctaFontSize: ctaBox ? ctaFontSize : null,
    }),
  });

  const warnings = [...preRenderIssues, ...postRenderIssues];
  for (const issue of postRenderIssues) {
    console.warn(`[compose] ${issue.severity}: ${issue.message}`);
  }

  const postRenderBlocking = postRenderIssues.filter(
    (w) => w.severity === "error"
  );
  if (postRenderBlocking.length > 0) {
    throw new Error(
      `Rendered artwork failed quality validation: ${postRenderBlocking
        .map((b) => b.message)
        .join("; ")}`
    );
  }

  const productionMode =
    request.product != null ? "protected_product" : "template_based";
  const mediaProvider =
    request.product != null ? "protected-composition" : "template-composition";

  return {
    buffer,
    width,
    height,
    layoutId: request.layoutId as LayoutId,
    aspectRatio: request.aspectRatio,
    productionMode,
    mediaProvider,
    warnings,
    backgroundStyle: geometry.backgroundStyle,
    placements: {
      logo: logoBox,
      product: productBox,
      headline: headlineBox,
      supporting: supportingBox,
      cta: ctaBox,
      facts: factsBox,
    },
    typography: {
      headlineFontSize: headlineBlock.fontSize,
      supportingFontSize: supportingBlock?.fontSize ?? null,
      ctaFontSize: ctaBox ? ctaFontSize : null,
    },
  };
}
