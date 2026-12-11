import {
  measureFontTextWidth,
  svgTextPathBlock,
} from "@/lib/creative/fonts";

export type TextBlock = {
  lines: string[];
  width: number;
  height: number;
  fontSize: number;
  lineHeight: number;
  /** True when source text could not fit without dropping words. */
  truncated?: boolean;
};

/**
 * Exact TrueType glyph advance width from the bundled Roboto font.
 */
export function measureTextWidth(
  text: string,
  fontSize: number,
  fontWeight: number | string = 700
): number {
  return measureFontTextWidth(text, fontSize, fontWeight);
}

export function layoutWrappedText(params: {
  text: string;
  maxWidth: number;
  fontSize: number;
  lineHeight: number;
  maxLines: number;
  fontWeight?: number | string;
  allowEllipsis?: boolean;
}): TextBlock {
  const weight = params.fontWeight ?? 700;
  const words = params.text.trim().split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let current = "";
  let truncated = false;

  for (const word of words) {
    const candidate = current ? `${current} ${word}` : word;
    if (measureTextWidth(candidate, params.fontSize, weight) <= params.maxWidth) {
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

  const width = Math.max(
    0,
    ...lines.map((line) => measureTextWidth(line, params.fontSize, weight))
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
  fontWeight?: number | string;
  allowEllipsis?: boolean;
}): TextBlock {
  let size = params.fontSize;
  let block = layoutWrappedText({
    text: params.text,
    maxWidth: params.maxWidth,
    fontSize: size,
    lineHeight: params.lineHeight,
    maxLines: params.maxLines,
    fontWeight: params.fontWeight,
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
      fontWeight: params.fontWeight,
      allowEllipsis: params.allowEllipsis,
    });
    if (size <= params.minFontSize) break;
  }
  return block;
}

/**
 * Render a wrapped text block as pure SVG `<path>` outlines using bundled
 * Roboto fonts (deterministic across Windows, macOS, and Vercel Linux).
 */
export function svgTextBlock(params: {
  x: number;
  y: number;
  block: TextBlock;
  fill: string;
  fontWeight?: number | string;
  anchor?: "start" | "middle" | "end";
  shadowOnLightText?: boolean;
}): string {
  return svgTextPathBlock({
    x: params.x,
    y: params.y,
    lines: params.block.lines,
    fontSize: params.block.fontSize,
    lineHeight: params.block.lineHeight,
    fill: params.fill,
    fontWeight: params.fontWeight ?? 700,
    anchor: params.anchor ?? "start",
    shadowOnLightText: params.shadowOnLightText,
  });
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
