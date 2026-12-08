import type { BrandConfig } from "@/lib/supabase/types";
import type { BrandPalette } from "@/lib/creative/types";
import { sanitizeHexColor } from "@/lib/creative/svg";

export function brandPaletteFromConfig(brand: BrandConfig): BrandPalette {
  return {
    primary: sanitizeHexColor(brand.primary_color, "#C8102E"),
    secondary: sanitizeHexColor(brand.secondary_color, "#1A1A1A"),
    accent: sanitizeHexColor(brand.accent_color, "#F5C518"),
    background: "#0F1115",
    textOnDark: "#FFFFFF",
    textOnLight: "#111111",
  };
}

export async function fetchLogoBuffer(
  logoUrl: string | null | undefined
): Promise<Buffer | null> {
  if (!logoUrl) {
    return null;
  }
  try {
    const response = await fetch(logoUrl);
    if (!response.ok) {
      return null;
    }
    return Buffer.from(await response.arrayBuffer());
  } catch {
    return null;
  }
}

export async function fetchImageBuffer(url: string): Promise<Buffer> {
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`Failed to download image (${response.status})`);
  }
  return Buffer.from(await response.arrayBuffer());
}
