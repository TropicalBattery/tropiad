import sharp from "sharp";

export function escapeSvgText(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** Approximate average glyph width for bold sans (fraction of font size). */
const CHAR_WIDTH = 0.55;

export function wrapTextToWidth(
  text: string,
  maxWidthPx: number,
  fontPx: number,
  maxLines: number
): { lines: string[]; fits: boolean; usedFontPx: number } {
  const words = text.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) {
    return { lines: [], fits: true, usedFontPx: fontPx };
  }

  const maxChars = Math.max(4, Math.floor(maxWidthPx / (fontPx * CHAR_WIDTH)));
  const lines: string[] = [];
  let current = "";

  for (const word of words) {
    const next = current ? `${current} ${word}` : word;
    if (next.length <= maxChars) {
      current = next;
    } else {
      if (current) lines.push(current);
      if (lines.length >= maxLines) {
        return { lines, fits: false, usedFontPx: fontPx };
      }
      current = word.length > maxChars ? `${word.slice(0, maxChars - 1)}…` : word;
    }
  }
  if (current && lines.length < maxLines) lines.push(current);
  else if (current) {
    return { lines, fits: false, usedFontPx: fontPx };
  }

  const leftover = words.join(" ").length > lines.join(" ").length;
  return { lines, fits: !leftover || lines.join(" ") === words.join(" "), usedFontPx: fontPx };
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
  const texts = params.lines
    .map((line, i) => {
      const y = startY + i * lineHeight;
      const body = escapeSvgText(line);
      const shadowEl = shadow
        ? `<text x="${x}" y="${y + 2}" text-anchor="${anchor}" font-size="${params.fontPx}" font-weight="700" fill="rgba(0,0,0,0.55)" font-family="Arial, Helvetica, sans-serif">${body}</text>`
        : "";
      return `${shadowEl}<text x="${x}" y="${y}" text-anchor="${anchor}" font-size="${params.fontPx}" font-weight="700" fill="${params.color}" font-family="Arial, Helvetica, sans-serif">${body}</text>`;
    })
    .join("\n");

  const svg = `<svg width="${params.width}" height="${params.height}" xmlns="http://www.w3.org/2000/svg">${texts}</svg>`;
  return sharp(Buffer.from(svg)).png().toBuffer();
}

export async function renderCtaPill(params: {
  width: number;
  height: number;
  label: string;
  bg: string;
  fg?: string;
}): Promise<Buffer> {
  const fg = params.fg ?? "#FFFFFF";
  const font = Math.min(28, Math.max(18, Math.floor(params.height * 0.42)));
  const r = Math.min(params.height / 2, 28);
  const svg = `<svg width="${params.width}" height="${params.height}" xmlns="http://www.w3.org/2000/svg">
  <rect x="0" y="0" width="${params.width}" height="${params.height}" rx="${r}" ry="${r}" fill="${params.bg}"/>
  <text x="${params.width / 2}" y="${params.height * 0.66}" text-anchor="middle" font-size="${font}" font-weight="700" fill="${fg}" font-family="Arial, Helvetica, sans-serif">${escapeSvgText(params.label)}</text>
</svg>`;
  return sharp(Buffer.from(svg)).png().toBuffer();
}
