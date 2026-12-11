import sharp from "sharp";

import {
  assertBundledFontsAvailable,
  fitFontSizeToWidth,
  measureFontTextWidth,
  sanitizeOverlayTextForBundledFont,
  svgTextPath,
} from "@/lib/creative/fonts";

export function escapeSvgText(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function truncateWordToWidth(
  word: string,
  maxWidthPx: number,
  fontPx: number
): string {
  if (measureFontTextWidth(word, fontPx, 700) <= maxWidthPx) return word;
  let end = word.length - 1;
  while (end > 1 && measureFontTextWidth(`${word.slice(0, end)}…`, fontPx, 700) > maxWidthPx) {
    end -= 1;
  }
  return `${word.slice(0, Math.max(1, end))}…`;
}

export function wrapTextToWidth(
  text: string,
  maxWidthPx: number,
  fontPx: number,
  maxLines: number
): { lines: string[]; fits: boolean; usedFontPx: number } {
  const clean = sanitizeOverlayTextForBundledFont(text);
  const words = clean.split(/\s+/).filter(Boolean);
  if (words.length === 0) {
    return { lines: [], fits: true, usedFontPx: fontPx };
  }

  const lines: string[] = [];
  let current = "";
  let truncated = false;

  for (const word of words) {
    const next = current ? `${current} ${word}` : word;
    if (measureFontTextWidth(next, fontPx, 700) <= maxWidthPx) {
      current = next;
    } else {
      if (current) lines.push(current);
      if (lines.length >= maxLines) {
        return { lines, fits: false, usedFontPx: fontPx };
      }
      if (measureFontTextWidth(word, fontPx, 700) > maxWidthPx) {
        current = truncateWordToWidth(word, maxWidthPx, fontPx);
        truncated = true;
      } else {
        current = word;
      }
    }
  }
  if (current && lines.length < maxLines) lines.push(current);
  else if (current) {
    return { lines, fits: false, usedFontPx: fontPx };
  }

  const allLinesFit =
    !truncated &&
    lines.every((l) => measureFontTextWidth(l, fontPx, 700) <= maxWidthPx);
  const joinedMatches = lines.join(" ") === words.join(" ");
  return { lines, fits: allLinesFit && joinedMatches, usedFontPx: fontPx };
}

/**
 * Fit headline into a box by shrinking font within [minFont, maxFont].
 */
export function fitTextBlock(params: {
  text: string;
  boxWidthPx: number;
  boxHeightPx: number;
  maxFontPx: number;
  minFontPx: number;
  maxLines: number;
  lineHeight?: number;
}): {
  lines: string[];
  fontPx: number;
  fits: boolean;
  blockHeightPx: number;
} {
  const lineHeight = params.lineHeight ?? 1.15;
  for (let font = params.maxFontPx; font >= params.minFontPx; font -= 2) {
    const wrapped = wrapTextToWidth(
      params.text,
      params.boxWidthPx,
      font,
      params.maxLines
    );
    const blockH = wrapped.lines.length * font * lineHeight;
    if (wrapped.fits && blockH <= params.boxHeightPx) {
      return {
        lines: wrapped.lines,
        fontPx: font,
        fits: true,
        blockHeightPx: blockH,
      };
    }
  }
  const fallback = wrapTextToWidth(
    params.text,
    params.boxWidthPx,
    params.minFontPx,
    params.maxLines
  );
  return {
    lines: fallback.lines,
    fontPx: params.minFontPx,
    fits: false,
    blockHeightPx: fallback.lines.length * params.minFontPx * lineHeight,
  };
}

export async function renderTextOverlay(params: {
  width: number;
  height: number;
  lines: string[];
  fontPx: number;
  align: "left" | "center" | "right";
  color: string;
  shadow?: boolean;
}): Promise<Buffer> {
  assertBundledFontsAvailable();
  const lineHeight = params.fontPx * 1.15;
  const startY =
    (params.height - params.lines.length * lineHeight) / 2 + params.fontPx * 0.85;
  const anchor =
    params.align === "left"
      ? "start"
      : params.align === "right"
        ? "end"
        : "middle";
  const x =
    params.align === "left"
      ? 0
      : params.align === "right"
        ? params.width
        : params.width / 2;

  const shadow = params.shadow !== false;
  const paths = params.lines
    .map((line, i) => {
      const cleanLine = sanitizeOverlayTextForBundledFont(line);
      if (!cleanLine) return "";
      const y = startY + i * lineHeight;
      const shadowPath = shadow
        ? svgTextPath({
            text: cleanLine,
            x,
            y: y + 2,
            fontSize: params.fontPx,
            fontWeight: 700,
            fill: "#000000",
            fillOpacity: 0.55,
            anchor,
          })
        : "";
      const fgPath = svgTextPath({
        text: cleanLine,
        x,
        y,
        fontSize: params.fontPx,
        fontWeight: 700,
        fill: params.color,
        anchor,
      });
      return `${shadowPath}${fgPath}`;
    })
    .filter(Boolean)
    .join("\n");

  const svg = `<svg width="${params.width}" height="${params.height}" xmlns="http://www.w3.org/2000/svg">${paths}</svg>`;
  return sharp(Buffer.from(svg)).png().toBuffer();
}

export async function renderCtaPill(params: {
  width: number;
  height: number;
  label: string;
  bg: string;
  fg?: string;
}): Promise<Buffer> {
  assertBundledFontsAvailable();
  const fg = params.fg ?? "#FFFFFF";
  const cleanLabel = sanitizeOverlayTextForBundledFont(params.label);
  const startFont = Math.min(28, Math.max(18, Math.floor(params.height * 0.42)));
  const fitted = fitFontSizeToWidth({
    text: cleanLabel,
    maxWidthPx: Math.max(40, params.width - 32),
    startFontPx: startFont,
    minFontPx: 14,
    fontWeight: 700,
  });
  const r = Math.min(params.height / 2, 28);
  const labelPath = svgTextPath({
    text: cleanLabel,
    x: params.width / 2,
    y: params.height * 0.66,
    fontSize: fitted.fontSize,
    fontWeight: 700,
    fill: fg,
    anchor: "middle",
  });
  const svg = `<svg width="${params.width}" height="${params.height}" xmlns="http://www.w3.org/2000/svg">
  <rect x="0" y="0" width="${params.width}" height="${params.height}" rx="${r}" ry="${r}" fill="${params.bg}"/>
  ${labelPath}
</svg>`;
  return sharp(Buffer.from(svg)).png().toBuffer();
}
