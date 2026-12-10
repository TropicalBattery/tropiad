import fs from "fs";
import path from "path";

import sharp from "sharp";

import { evaluateLayerPose } from "@/lib/video/programmatic/v2/motion";
import {
  fitTextBlock,
  renderCtaPill,
  renderTextOverlay,
} from "@/lib/video/programmatic/v2/typography";
import type {
  AssetRef,
  SceneLayer,
  SceneV2,
  StoryboardV2,
} from "@/lib/video/programmatic/v2/types";
import { trimProductBuffer } from "@/lib/creative/product-trim";

type ComposeContext = {
  board: StoryboardV2;
  assets: Map<string, AssetRef>;
  root: string;
  logoTransparentCache?: Buffer;
};

function resolveAssetPath(root: string, asset: AssetRef): string {
  return path.isAbsolute(asset.path) ? asset.path : path.join(root, asset.path);
}

async function gradientBuffer(
  width: number,
  height: number,
  from: string,
  to: string,
  angleDeg: number
): Promise<Buffer> {
  // Approximate linear gradient with SVG.
  const svg = `<svg width="${width}" height="${height}" xmlns="http://www.w3.org/2000/svg">
  <defs>
    <linearGradient id="g" gradientTransform="rotate(${angleDeg} 0.5 0.5)">
      <stop offset="0%" stop-color="${from}"/>
      <stop offset="100%" stop-color="${to}"/>
    </linearGradient>
  </defs>
  <rect width="100%" height="100%" fill="url(#g)"/>
</svg>`;
  return sharp(Buffer.from(svg)).png().toBuffer();
}

async function loadLogoTransparent(
  ctx: ComposeContext,
  asset: AssetRef
): Promise<Buffer> {
  if (ctx.logoTransparentCache) return ctx.logoTransparentCache;
  const file = resolveAssetPath(ctx.root, asset);
  const { data, info } = await sharp(file)
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const { width, height, channels } = info;
  for (let i = 0; i < width * height; i += 1) {
    const o = i * channels;
    const r = data[o];
    const g = data[o + 1];
    const b = data[o + 2];
    // Knock out near-black matte around logo artwork.
    if (r < 28 && g < 28 && b < 28) {
      data[o + 3] = 0;
    }
  }
  const buf = await sharp(data, {
    raw: { width, height, channels: 4 },
  })
    .png()
    .toBuffer();
  ctx.logoTransparentCache = buf;
  return buf;
}

async function prepareBackground(params: {
  ctx: ComposeContext;
  layer: SceneLayer;
  pose: ReturnType<typeof evaluateLayerPose>;
  width: number;
  height: number;
}): Promise<Buffer> {
  const { ctx, layer, pose, width, height } = params;
  const overscale = 1.12;
  const sw = Math.round(width * overscale);
  const sh = Math.round(height * overscale);

  let base: Buffer;
  if (layer.gradient) {
    base = await gradientBuffer(
      sw,
      sh,
      layer.gradient.from,
      layer.gradient.to,
      layer.gradient.angleDeg
    );
  } else if (layer.assetId) {
    const asset = ctx.assets.get(layer.assetId);
    if (!asset) throw new Error(`Missing background asset ${layer.assetId}`);
    if (asset.kind === "finished_ad") {
      throw new Error(`Refusing finished_ad as background: ${asset.id}`);
    }
    const file = resolveAssetPath(ctx.root, asset);
    // Prefer upper/attention framing for lifestyle so faces stay in 9:16 cover crop.
    const position =
      asset.kind === "lifestyle_photo" || asset.kind === "unbranded_background"
        ? "attention"
        : "centre";
    base = await sharp(file)
      .resize(sw, sh, { fit: "cover", position })
      .png()
      .toBuffer();
  } else if (layer.fill) {
    base = await sharp({
      create: {
        width: sw,
        height: sh,
        channels: 3,
        background: layer.fill,
      },
    })
      .png()
      .toBuffer();
  } else {
    base = await gradientBuffer(sw, sh, "#1a1a1a", "#0a0a0a", 180);
  }

  const maxX = sw - width;
  const maxY = sh - height;
  const left = Math.round(clamp(pose.panX, 0, 1) * maxX);
  const top = Math.round(clamp(pose.panY, 0, 1) * maxY);

  return sharp(base)
    .extract({ left, top, width, height })
    .png()
    .toBuffer();
}

function clamp(n: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, n));
}

async function prepareProduct(params: {
  ctx: ComposeContext;
  layer: SceneLayer;
  pose: ReturnType<typeof evaluateLayerPose>;
  canvasW: number;
  canvasH: number;
}): Promise<{ input: Buffer; left: number; top: number } | null> {
  const { ctx, layer, pose, canvasW, canvasH } = params;
  if (!layer.assetId) return null;
  const asset = ctx.assets.get(layer.assetId);
  if (!asset) return null;
  const file = resolveAssetPath(ctx.root, asset);
  if (!fs.existsSync(file)) return null;

  let buf: Buffer = Buffer.from(fs.readFileSync(file));
  if (asset.kind === "product_photo" || asset.kind === "product_png") {
    const trimmed = await trimProductBuffer(buf, {
      hasTransparency: asset.kind === "product_png",
      mimeType: file.toLowerCase().endsWith(".png") ? "image/png" : "image/jpeg",
    });
    buf = Buffer.from(trimmed.buffer);
  }

  const boxW = Math.round(layer.bounds.w * canvasW);
  const boxH = Math.round(layer.bounds.h * canvasH);
  const targetW = Math.round(boxW * pose.scale);
  const targetH = Math.round(boxH * pose.scale);

  const resized = await sharp(buf)
    .resize(targetW, targetH, { fit: "inside", withoutEnlargement: false })
    .png()
    .toBuffer({ resolveWithObject: true });

  const left = Math.round(
    layer.bounds.x * canvasW +
      (boxW - resized.info.width) / 2 +
      pose.offsetX * canvasW
  );
  const top = Math.round(
    layer.bounds.y * canvasH +
      (boxH - resized.info.height) / 2 +
      pose.offsetY * canvasH
  );

  let input = resized.data;
  if (pose.opacity < 0.999) {
    input = await sharp(input)
      .ensureAlpha()
      .composite([
        {
          input: Buffer.from([
            255,
            255,
            255,
            Math.round(pose.opacity * 255),
          ]),
          raw: { width: 1, height: 1, channels: 4 },
          tile: true,
          blend: "dest-in",
        },
      ])
      .png()
      .toBuffer();
  }

  // Soft ground shadow baked under product to reduce “floating cutout” look.
  const shadowW = Math.round(resized.info.width * 0.85);
  const shadowH = Math.max(18, Math.round(resized.info.height * 0.08));
  const shadowSvg = `<svg width="${shadowW}" height="${shadowH}" xmlns="http://www.w3.org/2000/svg">
  <ellipse cx="${shadowW / 2}" cy="${shadowH / 2}" rx="${shadowW / 2}" ry="${shadowH / 2}" fill="rgba(0,0,0,${0.35 * pose.opacity})"/>
</svg>`;
  const withShadow = await sharp({
    create: {
      width: Math.max(resized.info.width, shadowW),
      height: resized.info.height + Math.round(shadowH * 0.55),
      channels: 4,
      background: { r: 0, g: 0, b: 0, alpha: 0 },
    },
  })
    .composite([
      {
        input: Buffer.from(shadowSvg),
        left: Math.round((Math.max(resized.info.width, shadowW) - shadowW) / 2),
        top: resized.info.height - Math.round(shadowH * 0.35),
      },
      {
        input,
        left: Math.round((Math.max(resized.info.width, shadowW) - resized.info.width) / 2),
        top: 0,
      },
    ])
    .png()
    .toBuffer({ resolveWithObject: true });

  return {
    input: withShadow.data,
    left: left - Math.round((withShadow.info.width - resized.info.width) / 2),
    top,
  };
}

async function prepareTextLayer(params: {
  layer: SceneLayer;
  pose: ReturnType<typeof evaluateLayerPose>;
  canvasW: number;
  canvasH: number;
  brandPrimary: string;
}): Promise<{ input: Buffer; left: number; top: number } | null> {
  const { layer, pose, canvasW, canvasH, brandPrimary } = params;
  if (!layer.text || pose.opacity < 0.02) return null;

  const boxW = Math.round(layer.bounds.w * canvasW);
  const boxH = Math.round(layer.bounds.h * canvasH);
  const left = Math.round(layer.bounds.x * canvasW + pose.offsetX * canvasW);
  const top = Math.round(layer.bounds.y * canvasH + pose.offsetY * canvasH);

  if (layer.type === "cta") {
    const pill = await renderCtaPill({
      width: boxW,
      height: Math.min(boxH, 64),
      label: layer.text,
      bg: layer.fill ?? brandPrimary,
    });
    let input = pill;
    if (pose.opacity < 0.999) {
      input = await sharp(pill)
        .ensureAlpha()
        .composite([
          {
            input: Buffer.from([
              255,
              255,
              255,
              Math.round(pose.opacity * 255),
            ]),
            raw: { width: 1, height: 1, channels: 4 },
            tile: true,
            blend: "dest-in",
          },
        ])
        .png()
        .toBuffer();
    }
    return { input, left, top };
  }

  const fit = fitTextBlock({
    text: layer.text,
    boxWidthPx: boxW,
    boxHeightPx: boxH,
    maxFontPx: layer.maxFontPx,
    minFontPx: layer.minFontPx,
    maxLines: layer.maxLines,
  });

  const overlay = await renderTextOverlay({
    width: boxW,
    height: boxH,
    lines: fit.lines,
    fontPx: fit.fontPx,
    align: layer.align,
    color: layer.fill ?? "#FFFFFF",
  });

  let input = overlay;
  if (pose.opacity < 0.999) {
    input = await sharp(overlay)
      .ensureAlpha()
      .composite([
        {
          input: Buffer.from([
            255,
            255,
            255,
            Math.round(pose.opacity * 255),
          ]),
          raw: { width: 1, height: 1, channels: 4 },
          tile: true,
          blend: "dest-in",
        },
      ])
      .png()
      .toBuffer();
  }

  return { input, left, top };
}

async function prepareLogo(params: {
  ctx: ComposeContext;
  layer: SceneLayer;
  pose: ReturnType<typeof evaluateLayerPose>;
  canvasW: number;
  canvasH: number;
}): Promise<{ input: Buffer; left: number; top: number } | null> {
  const { ctx, layer, pose, canvasW, canvasH } = params;
  if (pose.opacity < 0.02) return null;
  const assetId = layer.assetId ?? ctx.board.brand.logoAssetId;
  const asset = ctx.assets.get(assetId);
  if (!asset) return null;

  const logo = await loadLogoTransparent(ctx, asset);
  const boxW = Math.round(layer.bounds.w * canvasW);
  const boxH = Math.round(layer.bounds.h * canvasH);
  const resized = await sharp(logo)
    .resize(boxW, boxH, { fit: "inside" })
    .png()
    .toBuffer({ resolveWithObject: true });

  let input = resized.data;
  if (pose.opacity < 0.999) {
    input = await sharp(input)
      .ensureAlpha()
      .composite([
        {
          input: Buffer.from([
            255,
            255,
            255,
            Math.round(pose.opacity * 255),
          ]),
          raw: { width: 1, height: 1, channels: 4 },
          tile: true,
          blend: "dest-in",
        },
      ])
      .png()
      .toBuffer();
  }

  const left = Math.round(
    layer.bounds.x * canvasW + (boxW - resized.info.width) / 2 + pose.offsetX * canvasW
  );
  const top = Math.round(
    layer.bounds.y * canvasH + (boxH - resized.info.height) / 2 + pose.offsetY * canvasH
  );
  return { input, left, top };
}

async function prepareGraphic(params: {
  layer: SceneLayer;
  pose: ReturnType<typeof evaluateLayerPose>;
  canvasW: number;
  canvasH: number;
}): Promise<{ input: Buffer; left: number; top: number } | null> {
  const { layer, pose, canvasW, canvasH } = params;
  if (pose.opacity < 0.02) return null;
  const w = Math.round(layer.bounds.w * canvasW * pose.scale);
  const h = Math.round(layer.bounds.h * canvasH * pose.scale);
  const color = layer.fill ?? "#C8102E";
  // Wide bounds → scrim/panel; narrow bounds → accent bar.
  const isPanel = layer.bounds.w >= 0.2;
  const svg = isPanel
    ? `<svg width="${w}" height="${h}" xmlns="http://www.w3.org/2000/svg">
  <defs>
    <linearGradient id="scrim" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="${color}" stop-opacity="0"/>
      <stop offset="55%" stop-color="${color}" stop-opacity="${pose.opacity}"/>
      <stop offset="100%" stop-color="${color}" stop-opacity="${pose.opacity}"/>
    </linearGradient>
  </defs>
  <rect width="100%" height="100%" fill="url(#scrim)"/>
</svg>`
    : `<svg width="${w}" height="${h}" xmlns="http://www.w3.org/2000/svg">
  <rect x="0" y="0" width="${Math.max(4, Math.round(w * 0.35))}" height="${h}" rx="2" fill="${color}" fill-opacity="${pose.opacity}"/>
</svg>`;
  const input = await sharp(Buffer.from(svg)).png().toBuffer();
  const left = Math.round(layer.bounds.x * canvasW + pose.offsetX * canvasW);
  const top = Math.round(layer.bounds.y * canvasH + pose.offsetY * canvasH);
  return { input, left, top };
}

/**
 * Compose one full canvas frame for a scene at scene-local time.
 * Background may pan/zoom; typography and logo are composited independently
 * so motion never crops text.
 */
export async function composeSceneFrame(
  board: StoryboardV2,
  scene: SceneV2,
  timeSec: number,
  root: string
): Promise<Buffer> {
  const ctx: ComposeContext = {
    board,
    assets: new Map(board.assets.map((a) => [a.id, a])),
    root,
  };
  const W = board.width;
  const H = board.height;

  const layers = [...scene.layers].sort((a, b) => a.zIndex - b.zIndex);
  const composites: Array<{
    input: Buffer;
    left: number;
    top: number;
  }> = [];

  let background: Buffer | null = null;

  for (const layer of layers) {
    const pose = evaluateLayerPose(layer, timeSec, scene.durationSeconds);

    if (layer.type === "background") {
      background = await prepareBackground({
        ctx,
        layer,
        pose,
        width: W,
        height: H,
      });
      continue;
    }

    let piece: { input: Buffer; left: number; top: number } | null = null;
    if (layer.type === "product") {
      piece = await prepareProduct({
        ctx,
        layer,
        pose,
        canvasW: W,
        canvasH: H,
      });
    } else if (layer.type === "logo") {
      piece = await prepareLogo({ ctx, layer, pose, canvasW: W, canvasH: H });
    } else if (
      layer.type === "headline" ||
      layer.type === "supporting" ||
      layer.type === "cta"
    ) {
      piece = await prepareTextLayer({
        layer,
        pose,
        canvasW: W,
        canvasH: H,
        brandPrimary: board.brand.primary,
      });
    } else if (layer.type === "graphic") {
      piece = await prepareGraphic({
        layer,
        pose,
        canvasW: W,
        canvasH: H,
      });
    }

    if (piece) {
      composites.push({
        input: piece.input,
        left: Math.max(0, Math.min(W - 1, piece.left)),
        top: Math.max(0, Math.min(H - 1, piece.top)),
      });
    }
  }

  if (!background) {
    background = await gradientBuffer(W, H, "#1a1a1a", "#0d0d0d", 180);
  }

  return sharp(background).composite(composites).jpeg({ quality: 90 }).toBuffer();
}
