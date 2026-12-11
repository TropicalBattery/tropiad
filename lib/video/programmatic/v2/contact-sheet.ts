import sharp from "sharp";

import {
  sanitizeOverlayTextForBundledFont,
  svgTextPath,
} from "@/lib/creative/fonts";

/**
 * Build a contact sheet from representative JPEG/PNG frame buffers.
 */
export async function buildContactSheet(params: {
  frames: Buffer[];
  columns?: number;
  thumbWidth?: number;
  labels?: string[];
}): Promise<Buffer> {
  const columns = params.columns ?? Math.min(4, Math.max(1, params.frames.length));
  const thumbW = params.thumbWidth ?? 240;
  const labels = params.labels ?? [];

  const thumbs: { buf: Buffer; w: number; h: number }[] = [];
  for (const frame of params.frames) {
    const meta = await sharp(frame).metadata();
    const aspect = (meta.height ?? 1280) / Math.max(1, meta.width ?? 720);
    const thumbH = Math.round(thumbW * aspect);
    const buf = await sharp(frame)
      .resize(thumbW, thumbH, { fit: "cover" })
      .jpeg({ quality: 85 })
      .toBuffer();
    thumbs.push({ buf, w: thumbW, h: thumbH });
  }

  const gap = 12;
  const labelH = 28;
  const rows = Math.ceil(thumbs.length / columns);
  const cellH = Math.max(...thumbs.map((t) => t.h)) + labelH;
  const sheetW = columns * thumbW + (columns + 1) * gap;
  const sheetH = rows * cellH + (rows + 1) * gap;

  const composites: Array<{ input: Buffer; left: number; top: number }> = [];
  for (let i = 0; i < thumbs.length; i += 1) {
    const col = i % columns;
    const row = Math.floor(i / columns);
    const left = gap + col * (thumbW + gap);
    const top = gap + row * (cellH + gap);
    composites.push({ input: thumbs[i].buf, left, top });

    const label = sanitizeOverlayTextForBundledFont(labels[i] ?? `f${i + 1}`) || `f${i + 1}`;
    const labelPath = svgTextPath({
      text: label,
      x: 0,
      y: 18,
      fontSize: 14,
      fontWeight: 500,
      fill: "#111111",
      anchor: "start",
    });
    const svg = `<svg width="${thumbW}" height="${labelH}" xmlns="http://www.w3.org/2000/svg">
      ${labelPath}
    </svg>`;
    composites.push({
      input: Buffer.from(svg),
      left,
      top: top + thumbs[i].h + 2,
    });
  }

  return sharp({
    create: {
      width: sheetW,
      height: sheetH,
      channels: 3,
      background: "#F3F4F6",
    },
  })
    .composite(composites)
    .jpeg({ quality: 90 })
    .toBuffer();
}
