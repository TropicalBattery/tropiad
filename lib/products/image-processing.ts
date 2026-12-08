import { createHash } from "crypto";

import {
  OPTIMIZED_MAX_EDGE,
  THUMBNAIL_MAX_EDGE,
} from "@/lib/products/constants";

export type InspectedImage = {
  buffer: Buffer;
  width: number;
  height: number;
  mimeType: string;
  hasTransparency: boolean;
  checksum: string;
};

export type ImageDerivatives = {
  optimized: Buffer;
  thumbnail: Buffer;
  optimizedMimeType: "image/jpeg" | "image/png";
  thumbnailMimeType: "image/jpeg";
  width: number;
  height: number;
  hasTransparency: boolean;
  checksum: string;
};

function sha256(buffer: Buffer): string {
  return createHash("sha256").update(buffer).digest("hex");
}

/**
 * Inspect raw image bytes with sharp. Preserves PNG alpha detection.
 */
export async function inspectImageBuffer(
  buffer: Buffer,
  fallbackMime?: string | null
): Promise<InspectedImage> {
  const { default: sharp } = await import("sharp");
  const image = sharp(buffer, { failOn: "none" });
  const metadata = await image.metadata();

  const hasTransparency =
    metadata.hasAlpha === true ||
    (metadata.format === "png" && metadata.channels === 4);

  const format = String(metadata.format ?? "");
  const mimeType =
    format === "png"
      ? "image/png"
      : format === "webp"
        ? "image/webp"
        : format === "jpeg" || format === "jpg"
          ? "image/jpeg"
          : fallbackMime?.startsWith("image/")
            ? fallbackMime
            : "application/octet-stream";

  return {
    buffer,
    width: metadata.width ?? 0,
    height: metadata.height ?? 0,
    mimeType,
    hasTransparency,
    checksum: sha256(buffer),
  };
}

/**
 * Build optimized + thumbnail derivatives.
 * PNG with transparency stays PNG for optimized; thumbnails are JPEG.
 */
export async function buildImageDerivatives(
  buffer: Buffer,
  fallbackMime?: string | null
): Promise<ImageDerivatives> {
  const inspected = await inspectImageBuffer(buffer, fallbackMime);
  const { default: sharp } = await import("sharp");

  const keepPng = inspected.hasTransparency || inspected.mimeType === "image/png";

  const optimizedPipeline = sharp(buffer, { failOn: "none" }).rotate().resize({
    width: OPTIMIZED_MAX_EDGE,
    height: OPTIMIZED_MAX_EDGE,
    fit: "inside",
    withoutEnlargement: true,
  });

  const optimized = keepPng
    ? await optimizedPipeline.png({ compressionLevel: 9 }).toBuffer()
    : await optimizedPipeline.jpeg({ quality: 88, mozjpeg: true }).toBuffer();

  const optimizedMeta = await sharp(optimized).metadata();

  const thumbnail = await sharp(buffer, { failOn: "none" })
    .rotate()
    .resize({
      width: THUMBNAIL_MAX_EDGE,
      height: THUMBNAIL_MAX_EDGE,
      fit: "inside",
      withoutEnlargement: true,
    })
    .jpeg({ quality: 80, mozjpeg: true })
    .toBuffer();

  return {
    optimized,
    thumbnail,
    optimizedMimeType: keepPng ? "image/png" : "image/jpeg",
    thumbnailMimeType: "image/jpeg",
    width: optimizedMeta.width ?? inspected.width,
    height: optimizedMeta.height ?? inspected.height,
    hasTransparency: inspected.hasTransparency,
    checksum: inspected.checksum,
  };
}
