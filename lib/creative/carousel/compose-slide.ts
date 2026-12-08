import sharp from "sharp";

import type { CarouselSlideBrief } from "@/lib/creative/carousel/types";
import { escapeSvgText as escapeXml } from "@/lib/creative/svg";

const SIZE = 1080;

function wrapLines(text: string, maxChars: number, maxLines: number): string[] {
  const words = text.trim().split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let current = "";
  for (const word of words) {
    const next = current ? `${current} ${word}` : word;
    if (next.length > maxChars && current) {
      lines.push(current);
      current = word;
      if (lines.length >= maxLines) break;
    } else {
      current = next;
    }
  }
  if (current && lines.length < maxLines) lines.push(current);
  return lines.slice(0, maxLines);
}

/**
 * Programmatic branded carousel slide (Sharp + SVG).
 * Does not require AI generation per slide.
 */
export async function composeCarouselSlide(params: {
  slide: CarouselSlideBrief;
  brandName?: string;
  primaryColor?: string;
  accentColor?: string;
  productImageBuffer?: Buffer | null;
}): Promise<{ buffer: Buffer; width: number; height: number }> {
  const brand = params.brandName ?? "Tropical Battery";
  const primary = params.primaryColor ?? "#0B3D2E";
  const accent = params.accentColor ?? "#F5C542";
  const headlineLines = wrapLines(params.slide.headline, 22, 3);
  const supportLines = wrapLines(params.slide.supportingText ?? "", 36, 3);

  const headlineSvg = headlineLines
    .map(
      (line, i) =>
        `<text x="72" y="${280 + i * 64}" font-size="52" font-weight="700" fill="#FFFFFF" font-family="Arial, Helvetica, sans-serif">${escapeXml(line)}</text>`
    )
    .join("");

  const supportSvg = supportLines
    .map(
      (line, i) =>
        `<text x="72" y="${520 + i * 40}" font-size="28" fill="#E8F5E9" font-family="Arial, Helvetica, sans-serif">${escapeXml(line)}</text>`
    )
    .join("");

  const cta =
    params.slide.role === "cta" && params.slide.ctaText
      ? `<rect x="72" y="860" width="360" height="72" rx="8" fill="${accent}" />
         <text x="252" y="908" text-anchor="middle" font-size="28" font-weight="700" fill="${primary}" font-family="Arial, Helvetica, sans-serif">${escapeXml(params.slide.ctaText)}</text>`
      : "";

  const svg = `<?xml version="1.0" encoding="UTF-8"?>
<svg width="${SIZE}" height="${SIZE}" viewBox="0 0 ${SIZE} ${SIZE}" xmlns="http://www.w3.org/2000/svg">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="${primary}"/>
      <stop offset="100%" stop-color="#06261C"/>
    </linearGradient>
  </defs>
  <rect width="100%" height="100%" fill="url(#bg)"/>
  <rect x="0" y="0" width="16" height="100%" fill="${accent}"/>
  <text x="72" y="96" font-size="26" font-weight="600" fill="${accent}" font-family="Arial, Helvetica, sans-serif">${escapeXml(brand)}</text>
  <text x="72" y="140" font-size="18" fill="#A7D7C5" font-family="Arial, Helvetica, sans-serif">Slide ${params.slide.index + 1} · ${escapeXml(params.slide.role)}</text>
  ${headlineSvg}
  ${supportSvg}
  ${cta}
</svg>`;

  let base = sharp(Buffer.from(svg)).png();

  if (params.productImageBuffer) {
    const product = await sharp(params.productImageBuffer)
      .resize(360, 360, { fit: "inside" })
      .png()
      .toBuffer();
    base = sharp(await base.toBuffer()).composite([
      { input: product, top: 640, left: 660 },
    ]);
  }

  const buffer = await base.jpeg({ quality: 88 }).toBuffer();
  return { buffer, width: SIZE, height: SIZE };
}
