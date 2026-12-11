import { designTokensFor } from "@/lib/creative/design-tokens";
import type { BackgroundStyleId } from "@/lib/creative/backgrounds";
import {
  ASPECT_DIMENSIONS,
  type AspectRatio,
  type LayoutId,
} from "@/lib/creative/types";

export type Rect = { x: number; y: number; w: number; h: number };

export type LayoutGeometry = {
  layoutId: LayoutId;
  canvas: { width: number; height: number };
  product: Rect | null;
  logo: Rect;
  headline: Rect;
  supporting: Rect | null;
  cta: Rect | null;
  factPanel: Rect | null;
  backgroundStyle: BackgroundStyleId;
  /** When true, treat as typographic brand campaign (no fake lifestyle photo). */
  typographicCampaign?: boolean;
  /** When true, copy is framed cleanly over a full-bleed photo without a product column. */
  photoOverlayMode?: boolean;
  textOnLight?: boolean;
};

function clampSeed(seed?: number): number {
  if (seed == null || Number.isNaN(seed)) return 0.35;
  return Math.min(1, Math.max(0, seed));
}

export function resolveLayoutGeometry(params: {
  layoutId: LayoutId;
  aspectRatio: AspectRatio;
  variationSeed?: number;
  backgroundOverride?: BackgroundStyleId;
  /** Explicit false when composing without a product cutout so layouts do not leave an empty product column. */
  hasProduct?: boolean;
  /** True when compositing over a full-bleed photographic background plate. */
  hasPhotographicBackground?: boolean;
}): LayoutGeometry {
  const { width, height } = ASPECT_DIMENSIONS[params.aspectRatio];
  const t = designTokensFor(params.aspectRatio);
  const seed = clampSeed(params.variationSeed);
  const productLeft = seed < 0.55;
  const hasProduct = params.hasProduct !== false;
  const hasPhotoBg = Boolean(params.hasPhotographicBackground);

  const logo: Rect = {
    x: t.safeLeft,
    y: t.safeTop,
    w: t.logoMaxWidth,
    h: t.logoMaxHeight,
  };

  const baseBg =
    params.backgroundOverride ??
    (params.layoutId === "seasonal_campaign"
      ? "seasonal_holiday"
      : params.layoutId === "educational_graphic"
        ? "edu_infographic"
        : params.layoutId === "lifestyle_awareness"
          ? "brand_awareness_typo"
          : params.layoutId === "retail_promotion"
            ? "fleet_b2b_grid"
            : params.layoutId === "technical_highlight"
              ? "dark_industrial"
              : params.layoutId === "product_spotlight"
                ? "warm_retail"
                : seed > 0.65
                  ? "spotlight"
                  : "premium_studio");

  if (params.layoutId === "educational_graphic") {
    return {
      layoutId: params.layoutId,
      canvas: { width, height },
      product: null,
      logo,
      headline: {
        x: t.safeLeft,
        y: Math.round(height * 0.18),
        w: width - t.safeLeft - t.safeRight,
        h: Math.round(height * 0.16),
      },
      supporting: {
        x: t.safeLeft,
        y: Math.round(height * 0.36),
        w: width - t.safeLeft - t.safeRight,
        h: Math.round(height * 0.08),
      },
      cta: {
        x: t.safeLeft,
        y: height - t.safeBottom - Math.round(height * 0.07),
        w: Math.round(width * 0.42),
        h: Math.round(height * 0.065),
      },
      // Fewer, larger tips — room for ~3 oversized icon rows on mobile.
      factPanel: {
        x: t.safeLeft,
        y: Math.round(height * 0.46),
        w: width - t.safeLeft - t.safeRight,
        h: Math.round(height * 0.36),
      },
      backgroundStyle: baseBg,
    };
  }

  if (params.layoutId === "lifestyle_awareness") {
    return {
      layoutId: params.layoutId,
      canvas: { width, height },
      product: null,
      logo: {
        x: width - t.safeRight - t.logoMaxWidth,
        y: height - Math.max(t.safeBottom, Math.round(height * 0.06)) - t.logoMaxHeight,
        w: t.logoMaxWidth,
        h: t.logoMaxHeight,
      },
      headline: {
        x: t.safeLeft + Math.round(width * 0.04),
        y: Math.round(height * 0.16),
        w: Math.round(width * 0.82),
        h: Math.round(height * 0.22),
      },
      supporting: {
        x: t.safeLeft + Math.round(width * 0.04),
        y: Math.round(height * 0.36),
        w: Math.round(width * 0.7),
        h: Math.round(height * 0.1),
      },
      cta: null,
      factPanel: null,
      backgroundStyle: baseBg,
      typographicCampaign: true,
      photoOverlayMode: hasPhotoBg,
    };
  }

  // Full-bleed photographic overlay mode (freeform AI scene with no product cutout):
  // Frame copy cleanly in the upper safe zone + bottom-left CTA so the central
  // photographic subject (vehicles, drivers, road) stays completely unobstructed
  // and no empty product-column split or mid-frame vertical scrim ever appears.
  if (hasPhotoBg && !hasProduct) {
    const isWide = params.aspectRatio === "16:9";
    const isTall = params.aspectRatio === "9:16";
    const copyW = isWide
      ? Math.round(width * 0.6)
      : width - t.safeLeft - t.safeRight;
    const headlineY = isWide
      ? t.safeTop + t.logoMaxHeight + Math.round(t.gutter * 1.15)
      : isTall
        ? t.safeTop + t.logoMaxHeight + Math.round(t.gutter * 1.3)
        : t.safeTop + t.logoMaxHeight + Math.round(t.gutter * 0.9);
    const headlineH = isWide
      ? Math.round(height * 0.24)
      : isTall
        ? Math.round(height * 0.16)
        : Math.round(height * 0.18);
    const supportingH = isWide
      ? Math.round(height * 0.12)
      : Math.round(height * 0.09);
    const ctaH = isWide
      ? Math.round(height * 0.095)
      : isTall
        ? Math.round(height * 0.055)
        : Math.round(height * 0.068);
    const ctaW = isWide
      ? Math.round(width * 0.32)
      : isTall
        ? Math.round(width * 0.56)
        : Math.round(width * 0.44);

    return {
      layoutId: params.layoutId,
      canvas: { width, height },
      product: null,
      logo,
      headline: {
        x: t.safeLeft,
        y: headlineY,
        w: copyW,
        h: headlineH,
      },
      supporting: {
        x: t.safeLeft,
        y: headlineY + headlineH + Math.round(t.gutter * 0.5),
        w: isWide ? Math.round(width * 0.54) : Math.round(copyW * 0.88),
        h: supportingH,
      },
      cta: {
        x: t.safeLeft,
        y: height - t.safeBottom - ctaH,
        w: ctaW,
        h: ctaH,
      },
      factPanel: null,
      backgroundStyle: baseBg,
      photoOverlayMode: true,
    };
  }

  // Non-product programmatic layouts (e.g. carousel seasonal slides or facts-backed B2B):
  // Never reserve a 40-50% empty product column when no product image exists.
  if (
    !hasProduct &&
    (params.layoutId === "seasonal_campaign" ||
      params.layoutId === "technical_highlight")
  ) {
    const fullW = width - t.safeLeft - t.safeRight;
    const headlineY = t.safeTop + t.logoMaxHeight + Math.round(t.gutter * 1.4);
    const headlineH = Math.round(height * 0.22);
    const supportingY = headlineY + headlineH + t.gutter;
    const supportingH = Math.round(height * 0.12);
    const ctaH = Math.round(height * (params.aspectRatio === "16:9" ? 0.095 : 0.072));
    const ctaW = Math.round(width * (params.aspectRatio === "16:9" ? 0.32 : 0.44));
    const ctaY = height - t.safeBottom - ctaH;
    const factPanel =
      params.layoutId === "technical_highlight"
        ? {
            x: t.safeLeft,
            y: supportingY + supportingH + Math.round(t.gutter * 0.6),
            w: fullW,
            h: Math.max(
              Math.round(height * 0.16),
              ctaY - (supportingY + supportingH) - t.gutter * 2
            ),
          }
        : null;

    return {
      layoutId: params.layoutId,
      canvas: { width, height },
      product: null,
      logo,
      headline: {
        x: t.safeLeft,
        y: headlineY,
        w: fullW,
        h: headlineH,
      },
      supporting: {
        x: t.safeLeft,
        y: supportingY,
        w: Math.round(fullW * 0.85),
        h: supportingH,
      },
      cta: {
        x: t.safeLeft,
        y: ctaY,
        w: ctaW,
        h: ctaH,
      },
      factPanel,
      backgroundStyle: baseBg,
      textOnLight:
        baseBg === "clean_light_studio" ||
        baseBg === "minimal_editorial" ||
        baseBg === "warm_retail",
    };
  }

  // Product-focused layouts — aspect-specific product + copy zones
  let product: Rect;
  let headline: Rect;
  let supporting: Rect;
  let cta: Rect;

  if (params.aspectRatio === "9:16") {
    product = {
      x: Math.round(width * 0.12),
      y: Math.round(height * 0.22),
      w: Math.round(width * 0.76),
      h: Math.round(height * 0.38),
    };
    headline = {
      x: t.safeLeft,
      y: Math.round(height * 0.64),
      w: width - t.safeLeft - t.safeRight,
      h: Math.round(height * 0.14),
    };
    supporting = {
      x: t.safeLeft,
      y: Math.round(height * 0.78),
      w: width - t.safeLeft - t.safeRight,
      h: Math.round(height * 0.08),
    };
    cta = {
      x: t.safeLeft,
      y: height - t.safeBottom - Math.round(height * 0.07),
      w: Math.round(width * 0.55),
      h: Math.round(height * 0.055),
    };
  } else if (params.aspectRatio === "16:9") {
    const textColW = Math.round(width * 0.4);
    const textX = productLeft ? width - t.safeRight - textColW : t.safeLeft;
    const productX = productLeft ? t.safeLeft : textX + textColW + t.gutter;
    const productW = productLeft
      ? textX - t.gutter - productX
      : width - t.safeRight - productX;
    product = {
      x: productX,
      y: Math.round(height * 0.18),
      w: productW,
      h: Math.round(height * 0.66),
    };
    headline = {
      x: textX,
      y: Math.round(height * 0.28),
      w: textColW,
      h: Math.round(height * 0.28),
    };
    supporting = {
      x: textX,
      y: Math.round(height * 0.58),
      w: textColW,
      h: Math.round(height * 0.14),
    };
    cta = {
      x: textX,
      y: height - t.safeBottom - Math.round(height * 0.12),
      w: Math.round(width * 0.28),
      h: Math.round(height * 0.1),
    };
  } else if (params.aspectRatio === "4:5") {
    if (params.layoutId === "retail_promotion") {
      // Full-bleed typographic B2B — do not leave a sparse empty product column.
      product = {
        x: Math.round(width * 0.08),
        y: Math.round(height * 0.58),
        w: Math.round(width * 0.34),
        h: Math.round(height * 0.2),
      };
      headline = {
        x: t.safeLeft + Math.round(width * 0.04),
        y: Math.round(height * 0.2),
        w: width - t.safeLeft - t.safeRight - Math.round(width * 0.04),
        h: Math.round(height * 0.22),
      };
      supporting = {
        x: t.safeLeft + Math.round(width * 0.04),
        y: Math.round(height * 0.46),
        w: Math.round(width * 0.78),
        h: Math.round(height * 0.12),
      };
      cta = {
        x: Math.round((width - Math.round(width * 0.48)) / 2),
        y: height - t.safeBottom - t.logoMaxHeight - Math.round(height * 0.1) - t.gutter,
        w: Math.round(width * 0.48),
        h: Math.round(height * 0.07),
      };
    } else {
      const textColW = Math.round(width * 0.38);
      const textX = productLeft ? width - t.safeRight - textColW : t.safeLeft;
      const productX = productLeft ? t.safeLeft : textX + textColW + t.gutter;
      const productW = productLeft
        ? textX - t.gutter - productX
        : width - t.safeRight - productX;
      product = {
        x: productX,
        y: Math.round(height * 0.2),
        w: productW,
        h: Math.round(height * 0.56),
      };
      headline = {
        x: textX,
        y: Math.round(height * 0.26),
        w: textColW,
        h: Math.round(height * 0.2),
      };
      supporting = {
        x: textX,
        y: Math.round(height * 0.52),
        w: textColW,
        h: Math.round(height * 0.14),
      };
      cta = {
        x: textX,
        y: height - t.safeBottom - Math.round(height * 0.09),
        w: Math.min(textColW, Math.round(width * 0.34)),
        h: Math.round(height * 0.065),
      };
    }
  } else {
    // 1:1
    if (params.layoutId === "retail_promotion") {
      const textX = Math.round(width * 0.56);
      product = {
        x: Math.round(width * 0.06),
        y: Math.round(height * 0.26),
        w: textX - Math.round(width * 0.06) - t.gutter,
        h: Math.round(height * 0.56),
      };
      headline = {
        x: textX,
        y: Math.round(height * 0.3),
        w: width - t.safeRight - textX,
        h: Math.round(height * 0.2),
      };
      supporting = {
        x: textX,
        y: Math.round(height * 0.54),
        w: width - t.safeRight - textX,
        h: Math.round(height * 0.16),
      };
      cta = {
        x: textX,
        y: height - t.safeBottom - Math.round(height * 0.1),
        w: Math.round(width * 0.34),
        h: Math.round(height * 0.075),
      };
    } else if (params.layoutId === "seasonal_campaign") {
      product = {
        x: Math.round(width * 0.18),
        y: Math.round(height * 0.3),
        w: Math.round(width * 0.64),
        h: Math.round(height * 0.4),
      };
      headline = {
        x: t.safeLeft,
        y: t.safeTop + t.logoMaxHeight + t.logoClearSpace + t.gutter,
        w: width - t.safeLeft - t.safeRight,
        h: Math.round(height * 0.12),
      };
      supporting = {
        x: t.safeLeft,
        y: Math.round(height * 0.74),
        w: Math.round(width * 0.55),
        h: Math.round(height * 0.1),
      };
      cta = {
        x: width - t.safeRight - Math.round(width * 0.32),
        y: height - t.safeBottom - Math.round(height * 0.09),
        w: Math.round(width * 0.32),
        h: Math.round(height * 0.07),
      };
    } else {
      // product_spotlight / technical_highlight — non-overlapping columns.
      // Slightly narrower, right-biased text column clears mid-plate props
      // (e.g. car keys) that sit on the product/copy seam.
      const textColW = Math.round(width * 0.34);
      const textPad = Math.round(width * 0.03);
      const textX = productLeft
        ? width - t.safeRight - textColW
        : t.safeLeft;
      const productX = productLeft ? t.safeLeft : textX + textColW + t.gutter;
      const productW = productLeft
        ? Math.max(
            Math.round(width * 0.4),
            textX - textPad - t.gutter - productX
          )
        : width - t.safeRight - productX;
      product = {
        x: productX,
        y: Math.round(height * 0.2),
        w: productW,
        h: Math.round(height * 0.62),
      };
      headline = {
        x: textX,
        y: Math.round(height * 0.24),
        w: textColW,
        h: Math.round(height * 0.16),
      };
      // Tight under headline on the copy panel (compose masks mid-plate props).
      supporting = {
        x: textX,
        y: Math.round(height * 0.4),
        w: textColW,
        h: Math.round(height * 0.08),
      };
      cta = {
        x: textX,
        y: height - t.safeBottom - Math.round(height * 0.1),
        w: Math.min(textColW, Math.round(width * 0.32)),
        h: Math.round(height * 0.075),
      };
    }
  }

  // Reserved band below the supporting slot; compose stacks measured copy first
  // then places facts underneath so multiline supporting never collides.
  const factPanel =
    params.layoutId === "technical_highlight"
      ? {
          x: supporting.x,
          y: supporting.y + supporting.h + Math.round(t.gutter * 0.5),
          w: supporting.w,
          h: Math.max(
            Math.round(height * 0.12),
            cta.y - (supporting.y + supporting.h) - t.gutter
          ),
        }
      : null;

  return {
    layoutId: params.layoutId,
    canvas: { width, height },
    product,
    logo:
      params.layoutId === "retail_promotion"
        ? {
            x: Math.round((width - t.logoMaxWidth) / 2),
            y: height - t.safeBottom - t.logoMaxHeight,
            w: t.logoMaxWidth,
            h: t.logoMaxHeight,
          }
        : logo,
    headline,
    supporting,
    cta,
    factPanel,
    backgroundStyle: baseBg,
    textOnLight:
      baseBg === "clean_light_studio" ||
      baseBg === "minimal_editorial" ||
      baseBg === "warm_retail",
  };
}
