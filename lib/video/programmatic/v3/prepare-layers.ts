import fs from "fs";
import path from "path";

import sharp from "sharp";

import {
  sanitizeOverlayTextForBundledFont,
  svgTextPath,
} from "@/lib/creative/fonts";
import { trimProductBuffer } from "@/lib/creative/product-trim";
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

export type PreparedLayer = {
  id: string;
  type: SceneLayer["type"];
  path: string;
  width: number;
  height: number;
  /** Pixel position of resting (fully revealed) placement. */
  x: number;
  y: number;
  layer: SceneLayer;
};

export type PreparedScene = {
  scene: SceneV2;
  layers: PreparedLayer[];
  /** Overscaled background path for FFmpeg crop-pan (if any). */
  backgroundOverscalePath: string | null;
  backgroundFill: string | null;
};

function resolveAsset(root: string, asset: AssetRef): string {
  if (/^https?:\/\//i.test(asset.path)) return asset.path;
  return path.isAbsolute(asset.path) ? asset.path : path.join(root, asset.path);
}

async function readAssetBuffer(fileOrUrl: string): Promise<Buffer> {
  if (/^https?:\/\//i.test(fileOrUrl)) {
    const res = await fetch(fileOrUrl);
    if (!res.ok) {
      throw new Error(`Failed to fetch video asset ${fileOrUrl}: HTTP ${res.status}`);
    }
    return Buffer.from(await res.arrayBuffer());
  }
  return Buffer.from(fs.readFileSync(fileOrUrl));
}

function isLightHex(color: string): boolean {
  const hex = color.replace("#", "").trim();
  if (!/^[0-9a-fA-F]{6}$/.test(hex)) return false;
  const r = parseInt(hex.slice(0, 2), 16);
  const g = parseInt(hex.slice(2, 4), 16);
  const b = parseInt(hex.slice(4, 6), 16);
  // Relative luminance approximation.
  return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255 > 0.62;
}

async function gradientPng(
  w: number,
  h: number,
  from: string,
  to: string,
  angle: number
): Promise<Buffer> {
  const svg = `<svg width="${w}" height="${h}" xmlns="http://www.w3.org/2000/svg">
  <defs><linearGradient id="g" gradientTransform="rotate(${angle} .5 .5)">
    <stop offset="0%" stop-color="${from}"/><stop offset="100%" stop-color="${to}"/>
  </linearGradient></defs>
  <rect width="100%" height="100%" fill="url(#g)"/>
</svg>`;
  return sharp(Buffer.from(svg)).png().toBuffer();
}

async function logoTransparent(file: string): Promise<Buffer> {
  const srcBuf = await readAssetBuffer(file);
  const { data, info } = await sharp(srcBuf)
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  for (let i = 0; i < info.width * info.height; i += 1) {
    const o = i * info.channels;
    if (data[o] < 28 && data[o + 1] < 28 && data[o + 2] < 28) {
      data[o + 3] = 0;
    }
  }
  return sharp(data, {
    raw: { width: info.width, height: info.height, channels: 4 },
  })
    .png()
    .toBuffer();
}

async function productWithShadow(
  file: string,
  boxW: number,
  boxH: number,
  kind: AssetRef["kind"]
): Promise<{ buf: Buffer; w: number; h: number }> {
  let buf: Buffer = await readAssetBuffer(file);
  if (kind === "product_photo" || kind === "product_png") {
    const trimmed = await trimProductBuffer(buf, {
      hasTransparency: kind === "product_png",
      mimeType: file.toLowerCase().endsWith(".png") ? "image/png" : "image/jpeg",
    });
    buf = Buffer.from(trimmed.buffer);
  }
  const resized = await sharp(buf)
    .resize(boxW, boxH, { fit: "inside" })
    .png()
    .toBuffer({ resolveWithObject: true });

  const shadowW = Math.round(resized.info.width * 0.9);
  const shadowH = Math.max(20, Math.round(resized.info.height * 0.09));
  const canvasW = Math.max(resized.info.width, shadowW);
  const canvasH = resized.info.height + Math.round(shadowH * 0.55);
  const shadowSvg = `<svg width="${shadowW}" height="${shadowH}" xmlns="http://www.w3.org/2000/svg">
    <ellipse cx="${shadowW / 2}" cy="${shadowH / 2}" rx="${shadowW / 2}" ry="${shadowH / 2}" fill="rgba(0,0,0,0.4)"/>
  </svg>`;
  const composed = await sharp({
    create: {
      width: canvasW,
      height: canvasH,
      channels: 4,
      background: { r: 0, g: 0, b: 0, alpha: 0 },
    },
  })
    .composite([
      {
        input: Buffer.from(shadowSvg),
        left: Math.round((canvasW - shadowW) / 2),
        top: resized.info.height - Math.round(shadowH * 0.35),
      },
      {
        input: resized.data,
        left: Math.round((canvasW - resized.info.width) / 2),
        top: 0,
      },
    ])
    .png()
    .toBuffer({ resolveWithObject: true });

  return {
    buf: composed.data,
    w: composed.info.width,
    h: composed.info.height,
  };
}

async function renderGraphicPlate(
  layer: SceneLayer,
  canvasW: number,
  canvasH: number
): Promise<{ buf: Buffer; w: number; h: number }> {
  const w = Math.round(layer.bounds.w * canvasW);
  const h = Math.round(layer.bounds.h * canvasH);
  const color = layer.fill ?? "#C8102E";
  const kind = layer.id.includes("thermo")
    ? "thermo"
    : layer.id.includes("trip")
      ? "trip"
      : layer.id.includes("terminal")
        ? "terminal"
        : layer.id.includes("charge")
          ? "charge"
          : layer.id.includes("step")
            ? "step"
            : layer.bounds.w >= 0.2
              ? "scrim"
              : "accent";

  let svg: string;
  if (kind === "scrim") {
    svg = `<svg width="${w}" height="${h}" xmlns="http://www.w3.org/2000/svg">
      <defs><linearGradient id="s" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="${color}" stop-opacity="0"/>
        <stop offset="45%" stop-color="${color}" stop-opacity="0.75"/>
        <stop offset="100%" stop-color="${color}" stop-opacity="0.88"/>
      </linearGradient></defs>
      <rect width="100%" height="100%" fill="url(#s)"/>
    </svg>`;
  } else if (kind === "thermo") {
    svg = `<svg width="${w}" height="${h}" xmlns="http://www.w3.org/2000/svg">
      <rect x="${w * 0.42}" y="${h * 0.08}" width="${w * 0.16}" height="${h * 0.62}" rx="10" fill="#E5E7EB"/>
      <rect x="${w * 0.45}" y="${h * 0.28}" width="${w * 0.1}" height="${h * 0.4}" rx="6" fill="#F5A000"/>
      <circle cx="${w / 2}" cy="${h * 0.78}" r="${w * 0.18}" fill="#C8102E"/>
      <circle cx="${w / 2}" cy="${h * 0.78}" r="${w * 0.1}" fill="#F5A000"/>
    </svg>`;
  } else if (kind === "trip") {
    svg = `<svg width="${w}" height="${h}" xmlns="http://www.w3.org/2000/svg">
      <path d="M ${w * 0.1} ${h * 0.7} Q ${w * 0.35} ${h * 0.2}, ${w * 0.55} ${h * 0.55} T ${w * 0.9} ${h * 0.35}"
        fill="none" stroke="#F5A000" stroke-width="8" stroke-linecap="round"/>
      <circle cx="${w * 0.1}" cy="${h * 0.7}" r="10" fill="#C8102E"/>
      <circle cx="${w * 0.9}" cy="${h * 0.35}" r="10" fill="#22C55E"/>
      <rect x="${w * 0.42}" y="${h * 0.42}" width="${w * 0.22}" height="${h * 0.16}" rx="4" fill="#E5E7EB"/>
    </svg>`;
  } else if (kind === "terminal") {
    svg = `<svg width="${w}" height="${h}" xmlns="http://www.w3.org/2000/svg">
      <rect x="${w * 0.2}" y="${h * 0.35}" width="${w * 0.6}" height="${h * 0.35}" rx="8" fill="#1F2937"/>
      <circle cx="${w * 0.38}" cy="${h * 0.28}" r="${w * 0.1}" fill="#C8102E"/>
      <circle cx="${w * 0.62}" cy="${h * 0.28}" r="${w * 0.1}" fill="#111111" stroke="#E5E7EB" stroke-width="3"/>
      <path d="M ${w * 0.3} ${h * 0.75} L ${w * 0.45} ${h * 0.55} L ${w * 0.55} ${h * 0.68} L ${w * 0.75} ${h * 0.4}"
        fill="none" stroke="#22C55E" stroke-width="6" stroke-linecap="round"/>
    </svg>`;
  } else if (kind === "charge") {
    svg = `<svg width="${w}" height="${h}" xmlns="http://www.w3.org/2000/svg">
      <rect x="${w * 0.15}" y="${h * 0.3}" width="${w * 0.6}" height="${h * 0.4}" rx="8" fill="none" stroke="#E5E7EB" stroke-width="6"/>
      <rect x="${w * 0.75}" y="${h * 0.4}" width="${w * 0.08}" height="${h * 0.2}" rx="2" fill="#E5E7EB"/>
      <rect x="${w * 0.2}" y="${h * 0.36}" width="${w * 0.4}" height="${h * 0.28}" rx="4" fill="#22C55E"/>
      <polygon points="${w * 0.48},${h * 0.22} ${w * 0.38},${h * 0.52} ${w * 0.48},${h * 0.52} ${w * 0.4},${h * 0.78} ${w * 0.58},${h * 0.42} ${w * 0.48},${h * 0.42}" fill="#F5A000"/>
    </svg>`;
  } else if (kind === "step") {
    const n = sanitizeOverlayTextForBundledFont(layer.text ?? "1").slice(0, 1) || "1";
    const stepPath = svgTextPath({
      text: n,
      x: w / 2,
      y: h * 0.66,
      fontSize: Math.min(w, h) * 0.45,
      fontWeight: 700,
      fill: "#FFFFFF",
      anchor: "middle",
    });
    svg = `<svg width="${w}" height="${h}" xmlns="http://www.w3.org/2000/svg">
      <circle cx="${w / 2}" cy="${h / 2}" r="${Math.min(w, h) * 0.42}" fill="${color}"/>
      ${stepPath}
    </svg>`;
  } else {
    svg = `<svg width="${w}" height="${h}" xmlns="http://www.w3.org/2000/svg">
      <rect x="0" y="0" width="${Math.max(4, Math.round(w * 0.35))}" height="${h}" rx="2" fill="${color}"/>
    </svg>`;
  }

  const buf = await sharp(Buffer.from(svg)).png().toBuffer();
  return { buf, w, h };
}

/**
 * Prepare reusable transparent/static plates once per scene (Sharp).
 * Motion is applied later by FFmpeg — no per-frame Sharp composition.
 */
export async function prepareSceneLayers(params: {
  board: StoryboardV2;
  scene: SceneV2;
  root: string;
  workDir: string;
  overscale?: number;
}): Promise<PreparedScene> {
  const { board, scene, root, workDir } = params;
  const overscale = params.overscale ?? 1.14;
  const W = board.width;
  const H = board.height;
  const assets = new Map(board.assets.map((a) => [a.id, a]));
  fs.mkdirSync(workDir, { recursive: true });

  const prepared: PreparedLayer[] = [];
  let backgroundOverscalePath: string | null = null;
  let backgroundFill: string | null = null;

  for (const layer of [...scene.layers].sort((a, b) => a.zIndex - b.zIndex)) {
    const boxW = Math.round(layer.bounds.w * W);
    const boxH = Math.round(layer.bounds.h * H);
    const x = Math.round(layer.bounds.x * W);
    const y = Math.round(layer.bounds.y * H);
    const out = path.join(workDir, `${layer.id}.png`);

    if (layer.type === "background") {
      const ow = Math.round(W * overscale);
      const oh = Math.round(H * overscale);
      let buf: Buffer;
      if (layer.gradient) {
        buf = await gradientPng(
          ow,
          oh,
          layer.gradient.from,
          layer.gradient.to,
          layer.gradient.angleDeg
        );
        // Add subtle vignette lighting for studio depth.
        const vignette = await sharp({
          create: {
            width: ow,
            height: oh,
            channels: 4,
            background: { r: 0, g: 0, b: 0, alpha: 0 },
          },
        })
          .composite([
            {
              input: Buffer.from(`<svg width="${ow}" height="${oh}" xmlns="http://www.w3.org/2000/svg">
                <defs><radialGradient id="v" cx="50%" cy="42%" r="65%">
                  <stop offset="0%" stop-color="#ffffff" stop-opacity="0.08"/>
                  <stop offset="70%" stop-color="#000000" stop-opacity="0"/>
                  <stop offset="100%" stop-color="#000000" stop-opacity="0.35"/>
                </radialGradient></defs>
                <rect width="100%" height="100%" fill="url(#v)"/>
              </svg>`),
              left: 0,
              top: 0,
            },
          ])
          .png()
          .toBuffer();
        buf = await sharp(buf).composite([{ input: vignette }]).png().toBuffer();
      } else if (layer.assetId) {
        const asset = assets.get(layer.assetId);
        if (!asset) throw new Error(`Missing asset ${layer.assetId}`);
        if (asset.kind === "finished_ad") {
          throw new Error(`finished_ad cannot be background: ${asset.id}`);
        }
        const position =
          asset.kind === "lifestyle_photo" || asset.kind === "unbranded_background"
            ? ((layer.animation.panY ?? 0) < 0 ? "north" : "attention")
            : "centre";
        const bgBuf = await readAssetBuffer(resolveAsset(root, asset));
        buf = await sharp(bgBuf)
          .resize(ow, oh, { fit: "cover", position })
          .png()
          .toBuffer();
      } else if (layer.fill) {
        buf = await sharp({
          create: {
            width: ow,
            height: oh,
            channels: 3,
            background: layer.fill,
          },
        })
          .png()
          .toBuffer();
        backgroundFill = layer.fill;
      } else {
        buf = await gradientPng(ow, oh, "#1a1a1a", "#0a0a0a", 180);
      }
      const bgPath = path.join(workDir, `${layer.id}-overscale.png`);
      fs.writeFileSync(bgPath, buf);
      backgroundOverscalePath = bgPath;
      // Also write a static full-frame fallback.
      const cropped = await sharp(buf)
        .extract({
          left: Math.round((ow - W) / 2),
          top: Math.round((oh - H) / 2),
          width: W,
          height: H,
        })
        .png()
        .toBuffer();
      fs.writeFileSync(out, cropped);
      prepared.push({
        id: layer.id,
        type: layer.type,
        path: out,
        width: W,
        height: H,
        x: 0,
        y: 0,
        layer,
      });
      continue;
    }

    if (layer.type === "product" && layer.assetId) {
      const asset = assets.get(layer.assetId);
      if (!asset) throw new Error(`Missing product ${layer.assetId}`);
      const prod = await productWithShadow(
        resolveAsset(root, asset),
        boxW,
        boxH,
        asset.kind
      );
      fs.writeFileSync(out, prod.buf);
      prepared.push({
        id: layer.id,
        type: layer.type,
        path: out,
        width: prod.w,
        height: prod.h,
        x: x + Math.round((boxW - prod.w) / 2),
        y: y + Math.round((boxH - prod.h) / 2),
        layer,
      });
      continue;
    }

    if (layer.type === "logo") {
      const assetId = layer.assetId ?? board.brand.logoAssetId;
      const asset = assets.get(assetId);
      if (!asset) throw new Error("Missing logo asset");
      const logo = await logoTransparent(resolveAsset(root, asset));
      const resized = await sharp(logo)
        .resize(boxW, boxH, { fit: "inside" })
        .png()
        .toBuffer({ resolveWithObject: true });

      // Contrast plate behind logo for red / photographic backgrounds.
      const padX = Math.round(resized.info.width * 0.12);
      const padY = Math.round(resized.info.height * 0.28);
      const plateW = resized.info.width + padX * 2;
      const plateH = resized.info.height + padY * 2;
      const needsDarkPlate =
        Boolean(layer.fill === "dark-plate") ||
        Boolean(backgroundFill && isLightHex(backgroundFill)) ||
        scene.layers.some(
          (l) =>
            l.type === "background" &&
            ((l.gradient?.from ?? "").toLowerCase().includes("c8102e") ||
              (l.gradient?.from ?? "").toLowerCase().startsWith("#c8") ||
              Boolean(l.assetId))
        );
      const plateSvg = `<svg width="${plateW}" height="${plateH}" xmlns="http://www.w3.org/2000/svg">
        <rect x="0" y="0" width="${plateW}" height="${plateH}" rx="${Math.round(plateH / 2)}"
          fill="${needsDarkPlate ? "rgba(0,0,0,0.55)" : "rgba(0,0,0,0.28)"}"/>
      </svg>`;
      const withPlate = await sharp({
        create: {
          width: plateW,
          height: plateH,
          channels: 4,
          background: { r: 0, g: 0, b: 0, alpha: 0 },
        },
      })
        .composite([
          { input: Buffer.from(plateSvg), left: 0, top: 0 },
          { input: resized.data, left: padX, top: padY },
        ])
        .png()
        .toBuffer({ resolveWithObject: true });

      fs.writeFileSync(out, withPlate.data);
      prepared.push({
        id: layer.id,
        type: layer.type,
        path: out,
        width: withPlate.info.width,
        height: withPlate.info.height,
        x: x + Math.round((boxW - withPlate.info.width) / 2),
        y: y + Math.round((boxH - withPlate.info.height) / 2),
        layer,
      });
      continue;
    }

    if (
      (layer.type === "headline" || layer.type === "supporting") &&
      layer.text
    ) {
      const minFont =
        layer.type === "supporting"
          ? Math.max(layer.minFontPx, 18)
          : layer.minFontPx;
      const fit = fitTextBlock({
        text: layer.text,
        boxWidthPx: boxW,
        boxHeightPx: boxH,
        maxFontPx: layer.maxFontPx,
        minFontPx: minFont,
        maxLines: layer.maxLines,
      });
      const plate = await renderTextOverlay({
        width: boxW,
        height: boxH,
        lines: fit.lines,
        fontPx: fit.fontPx,
        align: layer.align,
        color: layer.fill ?? "#FFFFFF",
      });
      fs.writeFileSync(out, plate);
      prepared.push({
        id: layer.id,
        type: layer.type,
        path: out,
        width: boxW,
        height: boxH,
        x,
        y,
        layer,
      });
      continue;
    }

    if (layer.type === "cta" && layer.text) {
      const bg = layer.fill ?? board.brand.primary;
      const fg = isLightHex(bg) ? "#111111" : "#FFFFFF";
      const pill = await renderCtaPill({
        width: boxW,
        height: Math.min(boxH, 64),
        label: layer.text,
        bg,
        fg,
      });
      const meta = await sharp(pill).metadata();
      fs.writeFileSync(out, pill);
      prepared.push({
        id: layer.id,
        type: layer.type,
        path: out,
        width: meta.width ?? boxW,
        height: meta.height ?? 56,
        x,
        y,
        layer,
      });
      continue;
    }

    if (layer.type === "graphic") {
      const g = await renderGraphicPlate(layer, W, H);
      fs.writeFileSync(out, g.buf);
      prepared.push({
        id: layer.id,
        type: layer.type,
        path: out,
        width: g.w,
        height: g.h,
        x,
        y,
        layer,
      });
    }
  }

  return {
    scene,
    layers: prepared,
    backgroundOverscalePath,
    backgroundFill,
  };
}
