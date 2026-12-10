import type { AspectRatio } from "@/lib/creative/types";
import { ASPECT_DIMENSIONS } from "@/lib/creative/types";

/** Brand-approved stack: Roboto preferred; Arial substitute per brand bible. */
export const FONT_STACK =
  "Roboto, Arial, Helvetica, 'Liberation Sans', sans-serif";

export type DesignTokens = {
  width: number;
  height: number;
  margin: number;
  gutter: number;
  safeTop: number;
  safeBottom: number;
  safeLeft: number;
  safeRight: number;
  logoMaxWidth: number;
  logoMaxHeight: number;
  logoClearSpace: number;
  headlineSize: number;
  headlineLineHeight: number;
  supportingSize: number;
  supportingLineHeight: number;
  ctaSize: number;
  ctaPadX: number;
  ctaPadY: number;
  factSize: number;
  minHeadlineSize: number;
  minSupportingSize: number;
  minCtaSize: number;
  productHeroMinRatio: number;
  productHeroMaxRatio: number;
  shadowBlur: number;
  shadowOpacity: number;
};

export function designTokensFor(aspectRatio: AspectRatio): DesignTokens {
  const { width, height } = ASPECT_DIMENSIONS[aspectRatio];
  const short = Math.min(width, height);
  const margin = Math.round(short * 0.06);

  const base: DesignTokens = {
    width,
    height,
    margin,
    gutter: Math.round(short * 0.035),
    safeTop: margin,
    safeBottom: margin,
    safeLeft: margin,
    safeRight: margin,
    logoMaxWidth: Math.round(width * 0.28),
    logoMaxHeight: Math.round(short * 0.09),
    logoClearSpace: Math.round(short * 0.02),
    headlineSize: Math.round(short * 0.062),
    headlineLineHeight: 1.12,
    supportingSize: Math.round(short * 0.032),
    supportingLineHeight: 1.35,
    ctaSize: Math.round(short * 0.028),
    ctaPadX: Math.round(short * 0.04),
    ctaPadY: Math.round(short * 0.018),
    factSize: Math.round(short * 0.028),
    minHeadlineSize: 28,
    minSupportingSize: 18,
    minCtaSize: 16,
    productHeroMinRatio: 0.45,
    productHeroMaxRatio: 0.65,
    shadowBlur: 18,
    shadowOpacity: 0.4,
  };

  switch (aspectRatio) {
    case "4:5":
      return {
        ...base,
        headlineSize: Math.round(short * 0.058),
        productHeroMinRatio: 0.48,
        productHeroMaxRatio: 0.62,
      };
    case "9:16":
      return {
        ...base,
        safeTop: Math.round(height * 0.08),
        safeBottom: Math.round(height * 0.1),
        headlineSize: Math.round(width * 0.078),
        supportingSize: Math.round(width * 0.038),
        logoMaxWidth: Math.round(width * 0.42),
        productHeroMinRatio: 0.5,
        productHeroMaxRatio: 0.68,
      };
    case "16:9":
      return {
        ...base,
        headlineSize: Math.round(height * 0.078),
        supportingSize: Math.round(height * 0.04),
        logoMaxWidth: Math.round(width * 0.2),
        productHeroMinRatio: 0.42,
        productHeroMaxRatio: 0.55,
      };
    default:
      return base;
  }
}

/** Phrases that must never appear as customer-facing ad copy. */
export const INTERNAL_COPY_PATTERNS: RegExp[] = [
  /verified inventory photo/i,
  /sku-linked creative/i,
  /no generative label edits/i,
  /product photograph preserved/i,
  /opaque product photo framed/i,
  /same spotlight layout adapted/i,
  /brand awareness without inventing/i,
  /photography preserved exactly/i,
  /no destructive cutout/i,
  /internal validation/i,
  /phase\s*2/i,
  /layout adapted for/i,
  /__PHASE\d+[A-Z0-9_]*__/i,
  /\bslide\s+\d+\s*[·•\-]\s*(intro|body|cta)\b/i,
  /\bpoint\s+\d+:\s*stay powered\b/i,
];

export function containsInternalCopy(text: string | null | undefined): boolean {
  if (!text) return false;
  return INTERNAL_COPY_PATTERNS.some((re) => re.test(text));
}

export function sanitizePublicCopy(text: string | null | undefined): string | null {
  if (!text) return null;
  const trimmed = text.trim();
  if (!trimmed || containsInternalCopy(trimmed)) {
    return null;
  }
  return trimmed;
}

const UNVERIFIED_OFFER_PATTERNS: RegExp[] = [
  /\bfree\s+battery\s+checks?\b/gi,
  /\bbook\s+a\s+free\b/gi,
  /\bfree\s+check\b/gi,
  /\bdiscount(?:s|ed)?\b/gi,
  /\bwarrant(?:y|ies)\b/gi,
  /\bcertifi(?:ed|cation|cations)\b/gi,
  /\btropiad[-\s]?certified\b/gi,
  /\bspecial\s+offer(?:s)?\b/gi,
  /\bhurricane[-\s]?season\s+offer/gi,
];

/**
 * Strip unverified promotional claims from marketing copy before composition.
 * Does not invent replacement offers — falls back to null when the line is mostly a claim.
 */
export function stripUnverifiedMarketingClaims(
  text: string | null | undefined
): string | null {
  const base = sanitizePublicCopy(text);
  if (!base) return null;
  let next = base;
  for (const pattern of UNVERIFIED_OFFER_PATTERNS) {
    next = next.replace(pattern, "");
  }
  next = next
    .replace(/\s{2,}/g, " ")
    .replace(/\s+([.,;:!?])/g, "$1")
    .replace(/^[\s,;:—–-]+|[\s,;:—–-]+$/g, "")
    .replace(/\btropiad-\s+/gi, "")
    .replace(/\s{2,}/g, " ")
    .trim();
  if (!next || next.length < 8) return null;
  if (UNVERIFIED_OFFER_PATTERNS.some((re) => re.test(next))) return null;
  // If stripping offers left a hollow fragment, drop the line.
  if (
    /^(get a|upgrade to a|book a|and upgrade)\b/i.test(next) ||
    /\b(get a and|upgrade to a)\b/i.test(next)
  ) {
    return null;
  }
  return next;
}
