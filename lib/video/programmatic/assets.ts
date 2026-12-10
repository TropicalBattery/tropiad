import path from "path";

import type { AssetKind, AssetRef } from "@/lib/video/programmatic/v2/types";

/**
 * Trusted local asset catalog for programmatic video.
 * Model/storyboard output may only reference ids from this catalog — never raw FS paths.
 */

export type CatalogAsset = AssetRef & {
  /** Relative to repo root; resolved at prepare time. */
  allowlisted: true;
};

const DEFAULT_LOGO: CatalogAsset = {
  id: "brand-logo",
  path: "public/tbc-logo.png",
  kind: "brand_logo",
  allowlisted: true,
};

const DEFAULT_PRODUCT: CatalogAsset = {
  id: "economy-battery",
  path: "reports/phase2-creative-tests/battery_spotlight_9x16-original.png",
  kind: "product_png",
  notes: "Authentic product cutout — label untouched.",
  allowlisted: true,
};

const DEFAULT_LIFESTYLE: CatalogAsset = {
  id: "branch-lifestyle",
  path: "reports/phase1-creative-tests/general_schnell-generated.jpg",
  kind: "lifestyle_photo",
  notes: "Only clean unbranded lifestyle still available locally.",
  allowlisted: true,
};

export type VideoAssetCatalog = {
  logo: CatalogAsset;
  products: CatalogAsset[];
  lifestyle: CatalogAsset[];
};

/** Build the default offline catalog used by local/mocked storyboard generation. */
export function buildDefaultVideoAssetCatalog(): VideoAssetCatalog {
  return {
    logo: DEFAULT_LOGO,
    products: [DEFAULT_PRODUCT],
    lifestyle: [DEFAULT_LIFESTYLE],
  };
}

/**
 * Map verified product_photos rows into catalog product assets.
 * Callers supply already-authorized rows (active + company-scoped).
 */
export function catalogFromProductPhotos(
  rows: Array<{
    id: string;
    optimized_path?: string | null;
    storage_path?: string | null;
    public_url?: string | null;
    sku?: string | null;
  }>,
  options?: { logoPath?: string; lifestyle?: CatalogAsset[] }
): VideoAssetCatalog {
  const products: CatalogAsset[] = [];
  for (const row of rows) {
    const pathOrUrl =
      row.optimized_path || row.storage_path || row.public_url || null;
    if (!pathOrUrl) continue;
    const kind: AssetKind = pathOrUrl.toLowerCase().endsWith(".png")
      ? "product_png"
      : "product_photo";
    products.push({
      id: `product-${row.id}`,
      path: pathOrUrl,
      kind,
      notes: row.sku ? `SKU ${row.sku}` : "Authenticated product library row",
      allowlisted: true,
    });
  }

  return {
    logo: {
      ...DEFAULT_LOGO,
      path: options?.logoPath ?? DEFAULT_LOGO.path,
    },
    products: products.length ? products : [DEFAULT_PRODUCT],
    lifestyle: options?.lifestyle?.length
      ? options.lifestyle
      : [DEFAULT_LIFESTYLE],
  };
}

export function selectPrimaryProduct(
  catalog: VideoAssetCatalog,
  preferredId?: string | null
): CatalogAsset {
  if (preferredId) {
    const hit = catalog.products.find((p) => p.id === preferredId);
    if (hit) return hit;
  }
  return catalog.products[0];
}

export function selectCleanLifestyle(
  catalog: VideoAssetCatalog
): CatalogAsset | null {
  return (
    catalog.lifestyle.find(
      (a) => a.kind === "lifestyle_photo" || a.kind === "unbranded_background"
    ) ?? null
  );
}

/** Reject finished ads and unknown paths before storyboard persistence. */
export function assertSafeStoryboardAssets(
  assets: AssetRef[],
  catalog: VideoAssetCatalog
): void {
  const allowed = new Map<string, CatalogAsset>();
  for (const a of [
    catalog.logo,
    ...catalog.products,
    ...catalog.lifestyle,
  ]) {
    allowed.set(a.id, a);
  }

  for (const asset of assets) {
    if (asset.kind === "finished_ad") {
      throw new Error(
        `Asset ${asset.id} is a finished_ad and cannot be used in programmatic video.`
      );
    }
    const trusted = allowed.get(asset.id);
    if (!trusted) {
      throw new Error(
        `Asset ${asset.id} is not in the trusted video catalog — refusing arbitrary path.`
      );
    }
    // Normalize to allowlisted path so model-supplied paths cannot escape.
    asset.path = trusted.path;
    asset.kind = trusted.kind;
  }
}

export function resolveCatalogPath(root: string, asset: AssetRef): string {
  return path.isAbsolute(asset.path)
    ? asset.path
    : path.join(root, asset.path);
}
