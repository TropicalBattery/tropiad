import sharp from "sharp";

export type TrimmedProduct = {
  buffer: Buffer;
  width: number;
  height: number;
  trimmed: boolean;
  /** Fraction of original pixels that were empty padding (approx). */
  paddingRatio: number;
  /** True when edge-connected near-white studio matte was made transparent. */
  matteRemoved?: boolean;
  /** Prefer a light composition layout when matte removal was unsafe/incomplete. */
  preferLightLayout?: boolean;
};

/**
 * Conservatively clear near-white studio backdrop pixels that are connected to
 * the image edge. Interior white (e.g. label highlights) is preserved.
 */
export async function removeEdgeConnectedNearWhite(
  input: Buffer,
  threshold = 245
): Promise<{ buffer: Buffer; width: number; height: number; removedRatio: number }> {
  const { data, info } = await sharp(input)
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const { width, height, channels } = info;
  const total = width * height;
  const visited = new Uint8Array(total);
  const queue = new Int32Array(total);
  let qh = 0;
  let qt = 0;
  let removed = 0;

  const isNearWhite = (idx: number) => {
    const i = idx * channels;
    return (
      data[i] >= threshold &&
      data[i + 1] >= threshold &&
      data[i + 2] >= threshold &&
      (channels < 4 || data[i + 3] > 8)
    );
  };

  const push = (x: number, y: number) => {
    const idx = y * width + x;
    if (visited[idx]) return;
    if (!isNearWhite(idx)) return;
    visited[idx] = 1;
    queue[qt++] = idx;
  };

  for (let x = 0; x < width; x += 1) {
    push(x, 0);
    push(x, height - 1);
  }
  for (let y = 0; y < height; y += 1) {
    push(0, y);
    push(width - 1, y);
  }

  while (qh < qt) {
    const idx = queue[qh++];
    const x = idx % width;
    const y = (idx / width) | 0;
    const i = idx * channels;
    data[i + 3] = 0;
    removed += 1;
    if (x > 0) push(x - 1, y);
    if (x + 1 < width) push(x + 1, y);
    if (y > 0) push(x, y - 1);
    if (y + 1 < height) push(x, y + 1);
  }

  const buffer = await sharp(data, {
    raw: { width, height, channels: 4 },
  })
    .png()
    .toBuffer();

  return {
    buffer,
    width,
    height,
    removedRatio: removed / Math.max(1, total),
  };
}

async function contentBoundingBox(
  input: Buffer,
  nearWhiteThreshold = 245
): Promise<{ left: number; top: number; width: number; height: number } | null> {
  const { data, info } = await sharp(input)
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });

  const { width, height, channels } = info;
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const i = (y * width + x) * channels;
      const r = data[i];
      const g = data[i + 1];
      const b = data[i + 2];
      const a = channels > 3 ? data[i + 3] : 255;
      const nearWhite = r >= nearWhiteThreshold && g >= nearWhiteThreshold && b >= nearWhiteThreshold;
      const transparent = a < 8;
      if (transparent || nearWhite) continue;
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
    }
  }

  if (maxX < minX || maxY < minY) return null;
  // Small pad so soft bottle shadows are not clipped harshly.
  const pad = 6;
  const left = Math.max(0, minX - pad);
  const top = Math.max(0, minY - pad);
  const right = Math.min(width - 1, maxX + pad);
  const bottom = Math.min(height - 1, maxY + pad);
  return {
    left,
    top,
    width: right - left + 1,
    height: bottom - top + 1,
  };
}

/**
 * Measure and trim empty padding so product scale uses the visible subject.
 * PNG: trim transparent edges. JPEG: content bbox ignoring near-white mats.
 * Never crops into the opaque product body aggressively.
 */
export async function trimProductBuffer(
  input: Buffer,
  options?: { hasTransparency?: boolean | null; mimeType?: string | null }
): Promise<TrimmedProduct> {
  const original = await sharp(input).ensureAlpha().png().toBuffer({
    resolveWithObject: true,
  });
  const ow = original.info.width;
  const oh = original.info.height;
  const treatAsOpaque =
    options?.hasTransparency === false ||
    options?.hasTransparency == null ||
    (typeof options?.mimeType === "string" &&
      /jpe?g/i.test(options.mimeType));

  try {
    if (treatAsOpaque) {
      // Flatten to a known white matte, then trim divergence from corner colour.
      const flattened = await sharp(original.data)
        .flatten({ background: { r: 255, g: 255, b: 255 } })
        .png()
        .toBuffer();

      let cropped = await sharp(flattened)
        .trim({
          background: { r: 255, g: 255, b: 255, alpha: 1 },
          threshold: 12,
        })
        .png()
        .toBuffer({ resolveWithObject: true })
        .catch(async () => {
          const box = await contentBoundingBox(flattened, 248);
          if (!box) {
            return {
              data: flattened,
              info: { width: ow, height: oh },
            } as { data: Buffer; info: { width: number; height: number } };
          }
          const extracted = await sharp(flattened)
            .extract(box)
            .png()
            .toBuffer({ resolveWithObject: true });
          return { data: extracted.data, info: extracted.info };
        });

      // If still almost full-frame, try a stricter content scan.
      if (cropped.info.width >= ow * 0.92 && cropped.info.height >= oh * 0.92) {
        const box = await contentBoundingBox(flattened, 250);
        if (
          box &&
          box.width < ow * 0.92 &&
          box.height < oh * 0.92 &&
          box.width >= ow * 0.08 &&
          box.height >= oh * 0.08
        ) {
          const extracted = await sharp(flattened)
            .extract(box)
            .png()
            .toBuffer({ resolveWithObject: true });
          cropped = { data: extracted.data, info: extracted.info };
        }
      }

      const tw = cropped.info.width;
      const th = cropped.info.height;
      const paddingRatio = 1 - (tw * th) / Math.max(1, ow * oh);
      if (tw < ow * 0.08 || th < oh * 0.08) {
        return {
          buffer: original.data,
          width: ow,
          height: oh,
          trimmed: false,
          paddingRatio: 0,
          preferLightLayout: true,
        };
      }

      // Edge-connected matte removal — preserves interior product whites.
      const matted = await removeEdgeConnectedNearWhite(cropped.data, 245);
      const safeRemoval =
        matted.removedRatio >= 0.08 && matted.removedRatio <= 0.92;
      if (!safeRemoval) {
        return {
          buffer: cropped.data,
          width: tw,
          height: th,
          trimmed: tw < ow || th < oh,
          paddingRatio: Math.max(0, paddingRatio),
          matteRemoved: false,
          preferLightLayout: true,
        };
      }

      // Re-trim transparent edges after matte removal.
      const final = await sharp(matted.buffer)
        .trim({ threshold: 1 })
        .png()
        .toBuffer({ resolveWithObject: true })
        .catch(() => ({ data: matted.buffer, info: { width: tw, height: th } }));

      return {
        buffer: final.data,
        width: final.info.width,
        height: final.info.height,
        trimmed: true,
        paddingRatio: Math.max(0, paddingRatio),
        matteRemoved: true,
        preferLightLayout: false,
      };
    }

    const trimmed = await sharp(original.data)
      .trim({
        threshold: 1,
        background: { r: 0, g: 0, b: 0, alpha: 0 },
      })
      .png()
      .toBuffer({ resolveWithObject: true });

    const tw = trimmed.info.width;
    const th = trimmed.info.height;
    const paddingRatio = 1 - (tw * th) / Math.max(1, ow * oh);

    if (tw < ow * 0.35 || th < oh * 0.35) {
      return {
        buffer: original.data,
        width: ow,
        height: oh,
        trimmed: false,
        paddingRatio: 0,
      };
    }

    return {
      buffer: trimmed.data,
      width: tw,
      height: th,
      trimmed: tw < ow || th < oh,
      paddingRatio: Math.max(0, paddingRatio),
    };
  } catch {
    return {
      buffer: original.data,
      width: ow,
      height: oh,
      trimmed: false,
      paddingRatio: 0,
    };
  }
}

export function fitInside(
  srcW: number,
  srcH: number,
  maxW: number,
  maxH: number
): { width: number; height: number } {
  const scale = Math.min(maxW / srcW, maxH / srcH);
  return {
    width: Math.max(1, Math.round(srcW * scale)),
    height: Math.max(1, Math.round(srcH * scale)),
  };
}
