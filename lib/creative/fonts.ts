import fs from "node:fs";
import path from "node:path";
import { parse as parseOpenTypeFont, type Font } from "opentype.js";

export type BundledFontWeight = 400 | 500 | 700 | 800;

const FONT_FILE_BY_WEIGHT: Record<BundledFontWeight, string> = {
  400: "Roboto-Regular.ttf",
  500: "Roboto-Medium.ttf",
  700: "Roboto-Bold.ttf",
  800: "Roboto-Black.ttf",
};

export class BundledFontError extends Error {
  readonly code = "font_unavailable";

  constructor(message: string) {
    super(message);
    this.name = "BundledFontError";
  }
}

const fontCache = new Map<BundledFontWeight, Font>();
let resolvedFontsDir: string | null = null;

export function normalizeFontWeight(
  weight?: number | string
): BundledFontWeight {
  const numeric =
    typeof weight === "number"
      ? weight
      : typeof weight === "string"
        ? Number.parseInt(weight, 10)
        : 700;
  if (!Number.isFinite(numeric) || numeric <= 450) return 400;
  if (numeric <= 649) return 500;
  if (numeric <= 799) return 700;
  return 800;
}

function candidateFontDirs(): string[] {
  const cwd = process.cwd();
  const candidates = [
    path.join(cwd, "assets", "fonts"),
    path.join(cwd, ".next", "server", "assets", "fonts"),
    path.resolve(__dirname, "..", "..", "assets", "fonts"),
    path.resolve(__dirname, "..", "..", "..", "assets", "fonts"),
  ];
  return Array.from(new Set(candidates));
}

export function resolveBundledFontsDir(): string {
  if (resolvedFontsDir && fs.existsSync(resolvedFontsDir)) {
    return resolvedFontsDir;
  }
  for (const dir of candidateFontDirs()) {
    const probe = path.join(dir, FONT_FILE_BY_WEIGHT[700]);
    if (fs.existsSync(probe)) {
      resolvedFontsDir = dir;
      return dir;
    }
  }
  throw new BundledFontError(
    `Bundled Roboto font assets not found. Checked: ${candidateFontDirs().join(", ")}`
  );
}

export function getBundledFont(weight?: number | string): Font {
  const normalized = normalizeFontWeight(weight);
  const cached = fontCache.get(normalized);
  if (cached) return cached;

  const dir = resolveBundledFontsDir();
  const filename = FONT_FILE_BY_WEIGHT[normalized];
  const fullPath = path.join(dir, filename);
  if (!fs.existsSync(fullPath)) {
    throw new BundledFontError(
      `Required bundled font file missing: ${fullPath}`
    );
  }

  let font: Font;
  try {
    const raw = fs.readFileSync(fullPath);
    const arrayBuffer = raw.buffer.slice(
      raw.byteOffset,
      raw.byteOffset + raw.byteLength
    );
    font = parseOpenTypeFont(arrayBuffer);
  } catch (error) {
    throw new BundledFontError(
      `Failed to parse bundled font ${filename}: ${error instanceof Error ? error.message : String(error)}`
    );
  }

  // Sanity-check Latin glyph presence so a corrupt font can never slip through.
  if (!font || font.numGlyphs < 100 || font.charToGlyph("A").index === 0) {
    throw new BundledFontError(
      `Bundled font ${filename} is missing required Latin glyphs.`
    );
  }

  fontCache.set(normalized, font);
  return font;
}

/**
 * Verifies all bundled Roboto font files exist on disk and that the primary
 * font parses with valid Latin glyphs. Individual weights parse lazily and
 * are cached on first use to keep cold-start latency low.
 */
export function assertBundledFontsAvailable(): {
  fontsDir: string;
  weightsLoaded: BundledFontWeight[];
} {
  const fontsDir = resolveBundledFontsDir();
  const weights: BundledFontWeight[] = [400, 500, 700, 800];
  for (const w of weights) {
    const fullPath = path.join(fontsDir, FONT_FILE_BY_WEIGHT[w]);
    if (!fs.existsSync(fullPath)) {
      throw new BundledFontError(
        `Required bundled font file missing: ${fullPath}`
      );
    }
  }
  getBundledFont(700);
  return { fontsDir, weightsLoaded: weights };
}

/**
 * Replace rare control/unsupported characters (e.g. non-breaking spaces or
 * variation selectors) while keeping standard typographic punctuation intact.
 */
export function normalizeRenderText(text: string): string {
  return text
    .replace(/\u00A0/g, " ")
    .replace(/[\u200B-\u200D\uFEFF]/g, "")
    .replace(/\u2026/g, "…")
    .trim();
}

const EMOJI_PICTOGRAPHIC_RE = new RegExp("\\p{Extended_Pictographic}", "gu");
const REGIONAL_INDICATOR_RE = new RegExp("\\p{Regional_Indicator}", "gu");

/**
 * Remove decorative color emoji / pictographic code points that are absent from
 * TrueType Roboto while preserving all Latin text, digits, currency symbols,
 * and standard typographic punctuation (em-dash, middle dot, ellipsis, etc.).
 */
export function sanitizeOverlayTextForBundledFont(text: string): string {
  return normalizeRenderText(
    text
      .replace(EMOJI_PICTOGRAPHIC_RE, " ")
      .replace(REGIONAL_INDICATOR_RE, " ")
      .replace(/[\uFE0E\uFE0F\u20E3\u200D]/g, "")
      .replace(/\s+/g, " ")
  );
}

export type GlyphCoverageResult = {
  ok: boolean;
  missingChars: string[];
  checkedChars: number;
};

/**
 * Verify every non-whitespace character in `text` maps to a real glyph
 * (glyph.index !== 0, never .notdef tofu) in the bundled Roboto font.
 */
export function verifyGlyphCoverage(
  text: string,
  weight?: number | string
): GlyphCoverageResult {
  const font = getBundledFont(weight);
  const normalized = normalizeRenderText(text);
  const missing = new Set<string>();
  let checkedChars = 0;

  for (const ch of Array.from(normalized)) {
    if (/\s/.test(ch)) continue;
    checkedChars += 1;
    const glyph = font.charToGlyph(ch);
    if (!glyph || glyph.index === 0) {
      missing.add(ch);
    }
  }

  return {
    ok: missing.size === 0,
    missingChars: Array.from(missing),
    checkedChars,
  };
}

function computeTrackedAdvanceWidth(
  font: Font,
  normalized: string,
  fontSize: number,
  letterSpacing: number
): number {
  if (!letterSpacing) {
    return font.getAdvanceWidth(normalized, fontSize, { kerning: true });
  }
  const glyphs = font.stringToGlyphs(normalized);
  if (glyphs.length === 0) return 0;
  const scale = fontSize / font.unitsPerEm;
  let width = 0;
  for (let i = 0; i < glyphs.length; i += 1) {
    const glyph = glyphs[i];
    if (glyph.advanceWidth) {
      width += glyph.advanceWidth * scale;
    }
    if (i < glyphs.length - 1) {
      width += font.getKerningValue(glyph, glyphs[i + 1]) * scale;
      width += letterSpacing;
    }
  }
  return width;
}

/**
 * Exact TrueType advance width using bundled Roboto metrics, kerning,
 * and optional letter-spacing tracking in pixels.
 */
export function measureFontTextWidth(
  text: string,
  fontSize: number,
  weight?: number | string,
  letterSpacing = 0
): number {
  const normalized = normalizeRenderText(text);
  if (!normalized || fontSize <= 0) return 0;
  const font = getBundledFont(weight);
  return Math.ceil(
    computeTrackedAdvanceWidth(font, normalized, fontSize, letterSpacing)
  );
}

/**
 * Fit a single-line label inside `maxWidthPx` using exact Roboto TrueType metrics.
 */
export function fitFontSizeToWidth(params: {
  text: string;
  maxWidthPx: number;
  startFontPx: number;
  minFontPx: number;
  fontWeight?: number | string;
  letterSpacing?: number;
}): { fontSize: number; width: number; fits: boolean } {
  const letterSpacing = params.letterSpacing ?? 0;
  const start = Math.max(params.minFontPx, Math.round(params.startFontPx));
  for (let size = start; size >= params.minFontPx; size -= 1) {
    const width = measureFontTextWidth(
      params.text,
      size,
      params.fontWeight,
      letterSpacing
    );
    if (width <= params.maxWidthPx) {
      return { fontSize: size, width, fits: true };
    }
  }
  const minWidth = measureFontTextWidth(
    params.text,
    params.minFontPx,
    params.fontWeight,
    letterSpacing
  );
  return {
    fontSize: params.minFontPx,
    width: minWidth,
    fits: minWidth <= params.maxWidthPx,
  };
}

export type SvgTextPathParams = {
  text: string;
  x: number;
  y: number;
  fontSize: number;
  fontWeight?: number | string;
  fill: string;
  fillOpacity?: number;
  anchor?: "start" | "middle" | "end";
  /** Optional tracking between adjacent glyphs in pixels (replaces SVG letter-spacing). */
  letterSpacing?: number;
  /** Optional dark contrast outline rendered beneath fill (no paint-order needed). */
  shadowStroke?: string | null;
  shadowStrokeWidth?: number;
};

/**
 * Render a single line of text directly into pure SVG `<path>` elements using
 * bundled Roboto TrueType outlines. Zero OS font / fontconfig / Pango dependency.
 */
export function svgTextPath(params: SvgTextPathParams): string {
  const normalized = normalizeRenderText(params.text);
  if (!normalized) return "";

  const font = getBundledFont(params.fontWeight);
  const letterSpacing = params.letterSpacing ?? 0;
  const advance = computeTrackedAdvanceWidth(
    font,
    normalized,
    params.fontSize,
    letterSpacing
  );

  const anchor = params.anchor ?? "start";
  const startX =
    anchor === "middle"
      ? params.x - advance / 2
      : anchor === "end"
        ? params.x - advance
        : params.x;

  let d = "";
  if (!letterSpacing) {
    const glyphPath = font.getPath(
      normalized,
      startX,
      params.y,
      params.fontSize,
      { kerning: true }
    );
    d = glyphPath.toPathData(2);
  } else {
    const glyphs = font.stringToGlyphs(normalized);
    const scale = params.fontSize / font.unitsPerEm;
    let cursorX = startX;
    const parts: string[] = [];
    for (let i = 0; i < glyphs.length; i += 1) {
      const glyph = glyphs[i];
      const pathData = glyph.getPath(cursorX, params.y, params.fontSize).toPathData(2);
      if (pathData) parts.push(pathData);
      if (glyph.advanceWidth) {
        cursorX += glyph.advanceWidth * scale;
      }
      if (i < glyphs.length - 1) {
        cursorX += font.getKerningValue(glyph, glyphs[i + 1]) * scale;
        cursorX += letterSpacing;
      }
    }
    d = parts.join(" ");
  }
  if (!d) return "";

  const opacityAttr =
    params.fillOpacity != null ? ` fill-opacity="${params.fillOpacity}"` : "";

  const shadow =
    params.shadowStroke && (params.shadowStrokeWidth ?? 0) > 0
      ? `<path d="${d}" fill="none" stroke="${params.shadowStroke}" stroke-width="${params.shadowStrokeWidth}" stroke-linejoin="round" stroke-linecap="round"/>`
      : "";

  return `${shadow}<path d="${d}" fill="${params.fill}"${opacityAttr}/>`;
}

/**
 * Render a multi-line text block as pure SVG `<path>` elements.
 */
export function svgTextPathBlock(params: {
  x: number;
  y: number;
  lines: string[];
  fontSize: number;
  lineHeight: number;
  fill: string;
  fontWeight?: number | string;
  anchor?: "start" | "middle" | "end";
  shadowOnLightText?: boolean;
}): string {
  const isPureWhite =
    params.fill.toLowerCase() === "#ffffff" ||
    params.fill.toLowerCase() === "#fff";
  const useShadow = params.shadowOnLightText !== false && isPureWhite;
  const shadowStroke = useShadow ? "rgba(0,0,0,0.45)" : null;
  const shadowStrokeWidth = useShadow
    ? Math.max(2, Math.round(params.fontSize * 0.055))
    : 0;

  return params.lines
    .map((line, index) => {
      const baselineY =
        params.y +
        (index === 0
          ? 0
          : index * Math.round(params.fontSize * params.lineHeight));
      return svgTextPath({
        text: line,
        x: params.x,
        y: baselineY,
        fontSize: params.fontSize,
        fontWeight: params.fontWeight ?? 700,
        fill: params.fill,
        anchor: params.anchor ?? "start",
        shadowStroke,
        shadowStrokeWidth,
      });
    })
    .filter(Boolean)
    .join("");
}
