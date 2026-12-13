import { NextResponse } from "next/server";
import sharp from "sharp";

import { requireAppSession } from "@/lib/api/require-post-access";
import { apiError } from "@/lib/api/response";
import { renderBackgroundSvg, type BackgroundStyleId } from "@/lib/creative/backgrounds";
import { loadCompanyBrand } from "@/lib/creative/document/store";
import { ASPECT_DIMENSIONS, ASPECT_RATIOS, type AspectRatio } from "@/lib/creative/types";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const STYLES = new Set<BackgroundStyleId>([
  "premium_studio",
  "dark_industrial",
  "clean_light_studio",
  "spotlight",
  "abstract_energy",
  "product_podium",
  "minimal_editorial",
  "seasonal_holiday",
  "brand_awareness_typo",
  "edu_infographic",
  "warm_retail",
  "fleet_b2b_grid",
]);

export async function GET(request: Request) {
  const access = await requireAppSession("workspace.view");
  if (!access.ok) return access.response;
  const url = new URL(request.url);
  const style = url.searchParams.get("style") as BackgroundStyleId | null;
  const aspect = (url.searchParams.get("aspect") ?? "1:1") as AspectRatio;
  if (!style || !STYLES.has(style) || !ASPECT_RATIOS.includes(aspect)) {
    return apiError("A valid background style and aspect ratio are required.", 400);
  }
  const brand = await loadCompanyBrand(access.companyId);
  const { width, height } = ASPECT_DIMENSIONS[aspect];
  const svg = renderBackgroundSvg({
    width,
    height,
    style,
    primary: brand.primary_color,
    secondary: brand.secondary_color,
    accent: brand.accent_color,
  });
  const jpeg = await sharp(svg).jpeg({ quality: 88 }).toBuffer();
  return new NextResponse(new Uint8Array(jpeg), {
    headers: {
      "Content-Type": "image/jpeg",
      "Cache-Control": "private, max-age=300",
    },
  });
}
