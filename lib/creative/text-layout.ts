import { FONT_STACK } from "@/lib/creative/design-tokens";
import { escapeSvgText } from "@/lib/creative/svg";

/** Approximate glyph width factor for sans-serif caps/mixed advertising type.
 * Slightly conservative so wrapped lines do not clip the canvas edge. */
const AVG_CHAR_FACTOR = 0.58;

export type TextBlock = {
  lines: string[];
  width: number;
  height: number;
  fontSize: number;
  lineHeight: number;
  /** True when source text could not fit without dropping words. */
  truncated?: boolean;
};

export function measureTextWidth(text: string, fontSize: number): number {
  // Slightly heavier for uppercase / bold headlines.
  const upperRatio =
    text.length === 0
      ? 0
      : text.split("").filter((c) => c >= "A" && c <= "Z").length / text.length;
  const factor = AVG_CHAR_FACTOR + upperRatio * 0.08;
  return Math.ceil(text.length * fontSize * factor);
}

export function layoutWrappedText(params: {
  text: string;
  maxWidth: number;
  fontSize: number;
  lineHeight: number;
  maxLines: number;
  allowEllipsis?: boolean;
}): TextBlock {
  const words = params.text.trim().split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let current = "";
  let truncated = false;

  for (const word of words) {
    const candidate = current ? `${current} ${word}` : word;
    if (measureTextWidth(candidate, params.fontSize) <= params.maxWidth) {
      current = candidate;
      continue;
    }
    if (current) lines.push(current);
    current = word;
    if (lines.length >= params.maxLines) {
      truncated = true;
      current = "";
      break;
    }
  }
  if (current && lines.length < params.maxLines) {
    lines.push(current);
  } else if (current) {
    truncated = true;
  }

  const consumed = lines.join(" ").trim();
  if (consumed.length < params.text.trim().length) {
    truncated = true;
    if (params.allowEllipsis !== false && lines[lines.length - 1]) {
      const last = lines[lines.length - 1];
      lines[lines.length - 1] =
        last.length > 4
          ? `${last.slice(0, Math.max(1, last.length - 2)).trim()}…`
          : "…";
    }
  }

  // When ellipsis is forbidden, keep full last line content that already fits.
  if (params.allowEllipsis === false && truncated) {
    // Leave lines as complete words that fit; caller should flag for revision.
  }

  const width = Math.max(
    0,
    ...lines.map((line) => measureTextWidth(line, params.fontSize))
  );
  const height = Math.ceil(
    lines.length * params.fontSize * params.lineHeight
  );

  return {
    lines,
    width,
    height,
    fontSize: params.fontSize,
    lineHeight: params.lineHeight,
    truncated,
  };
}

export function shrinkToFit(params: {
  text: string;
  maxWidth: number;
  maxHeight: number;
  fontSize: number;
  minFontSize: number;
  lineHeight: number;
  maxLines: number;
  allowEllipsis?: boolean;
}): TextBlock {
  let size = params.fontSize;
  let block = layoutWrappedText({
    text: params.text,
    maxWidth: params.maxWidth,
    fontSize: size,
    lineHeight: params.lineHeight,
    maxLines: params.maxLines,
    allowEllipsis: params.allowEllipsis,
  });
  while (
    (block.height > params.maxHeight ||
      block.width > params.maxWidth ||
      block.truncated) &&
    size > params.minFontSize
  ) {
    size = Math.max(params.minFontSize, size - 2);
    block = layoutWrappedText({
      text: params.text,
      maxWidth: params.maxWidth,
      fontSize: size,
      lineHeight: params.lineHeight,
      maxLines: params.maxLines,
      allowEllipsis: params.allowEllipsis,
    });
    if (size <= params.minFontSize) break;
  }
  return block;
}

export function svgTextBlock(params: {
  x: number;
  y: number;
  block: TextBlock;
  fill: string;
  fontWeight?: number | string;
  anchor?: "start" | "middle" | "end";
}): string {
  const anchor = params.anchor ?? "start";
  const weight = params.fontWeight ?? 700;
  const tspans = params.block.lines
    .map((line, index) => {
      const dy =
        index === 0
          ? 0
          : Math.round(params.block.fontSize * params.block.lineHeight);
      return `<tspan x="${params.x}" dy="${dy}">${escapeSvgText(line)}</tspan>`;
    })
    .join("");
  const stroke =
    params.fill === "#FFFFFF" || params.fill === "#fff"
      ? ` stroke="rgba(0,0,0,0.45)" stroke-width="${Math.max(1, Math.round(params.block.fontSize * 0.04))}" paint-order="stroke fill"`
      : "";
  return `<text x="${params.x}" y="${params.y}" text-anchor="${anchor}" fill="${params.fill}"${stroke} font-family="${FONT_STACK}" font-size="${params.block.fontSize}" font-weight="${weight}">${tspans}</text>`;
}

export type RectBox = { x: number; y: number; w: number; h: number };

export function rectsOverlap(a: RectBox, b: RectBox, pad = 0): boolean {
  return !(
    a.x + a.w + pad <= b.x ||
    b.x + b.w + pad <= a.x ||
    a.y + a.h + pad <= b.y ||
    b.y + b.h + pad <= a.y
  );
}

export function rectInsideCanvas(
  r: RectBox,
  width: number,
  height: number,
  inset = 0
): boolean {
  return (
    r.x >= inset &&
    r.y >= inset &&
    r.x + r.w <= width - inset &&
    r.y + r.h <= height - inset
  );
}
