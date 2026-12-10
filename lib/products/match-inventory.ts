import { createAdminClient } from "@/lib/supabase/admin";
import { OVERSTOCK_TENANT_ID } from "@/lib/products/constants";
import {
  parseProductFilename,
  type ParsedProductFilename,
} from "@/lib/products/filename-parse";

export type InventoryProduct = {
  sku: string;
  name: string;
  category: string | null;
  item_class: string | null;
  description: string | null;
  barcode: string | null;
  vendor_item_number: string | null;
  brand: string | null;
  is_active: boolean | null;
};

export type MatchCandidate = {
  sku: string;
  name: string;
  category: string | null;
  score: number;
  reason: string;
};

export type ImageMatchResult = {
  parsed: ParsedProductFilename;
  matchStatus: "unmatched" | "ambiguous" | "suggested";
  matchMethod: string | null;
  matchConfidence: "high" | "medium" | "low" | null;
  suggestedSku: string | null;
  suggestedName: string | null;
  alternativeSkus: Array<{ sku: string; name: string; reason: string }>;
  matchNotes: string | null;
};

type PublicProductsQuery = {
  select: (columns: string) => {
    eq: (
      column: string,
      value: string
    ) => {
      order: (
        column: string,
        options?: { ascending?: boolean }
      ) => {
        range: (
          from: number,
          to: number
        ) => Promise<{
          data: InventoryProduct[] | null;
          error: { message: string } | null;
        }>;
      };
    };
  };
};

type UntypedPublicClient = {
  from: (table: string) => PublicProductsQuery;
};

let cachedCatalogue: InventoryProduct[] | null = null;

export async function loadInventoryCatalogue(
  forceRefresh = false
): Promise<InventoryProduct[]> {
  if (cachedCatalogue && !forceRefresh) {
    return cachedCatalogue;
  }

  const admin = createAdminClient();
  const publicDb = admin.schema("public") as unknown as UntypedPublicClient;
  const pageSize = 1000;
  const all: InventoryProduct[] = [];

  for (let from = 0; ; from += pageSize) {
    const to = from + pageSize - 1;
    const { data, error } = await publicDb
      .from("products")
      .select(
        "sku, name, category, item_class, description, barcode, vendor_item_number, brand, is_active"
      )
      .eq("tenant_id", OVERSTOCK_TENANT_ID)
      .order("sku", { ascending: true })
      .range(from, to);

    if (error) {
      throw new Error(`Failed to load inventory catalogue: ${error.message}`);
    }

    const page = (data ?? []).map((row) => ({
      sku: row.sku,
      name: row.name,
      category: row.category ?? null,
      item_class: (row as InventoryProduct).item_class ?? null,
      description: (row as InventoryProduct).description ?? null,
      barcode: (row as InventoryProduct).barcode ?? null,
      vendor_item_number: (row as InventoryProduct).vendor_item_number ?? null,
      brand: (row as InventoryProduct).brand ?? null,
      is_active: row.is_active ?? null,
    }));
    all.push(...page.filter((row) => Boolean(row.sku && row.name)));
    if (page.length < pageSize) {
      break;
    }
  }

  cachedCatalogue = all;
  return cachedCatalogue;
}

export function clearInventoryCatalogueCache(): void {
  cachedCatalogue = null;
}

function normalizeForCompare(value: string): string {
  return value
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, "")
    .trim();
}

function hasPolarityMarker(text: string, polarity: "L" | "R"): boolean {
  const upper = text.toUpperCase();
  const patterns =
    polarity === "L"
      ? [/-L\b/, /\bL\b/, /LEFT/, /-L\//, /L\s*\/$/, /L\s*-/]
      : [/-R\b/, /\bR\b/, /RIGHT/, /-R\//, /R\s*\/$/, /R\s*-/];
  return patterns.some((pattern) => pattern.test(upper));
}

function isBatteryCatalogueRow(product: InventoryProduct): boolean {
  const blob = `${product.category ?? ""} ${product.item_class ?? ""}`.toUpperCase();
  return blob.includes("BATT");
}

function isAccessoryCatalogueRow(product: InventoryProduct): boolean {
  const blob = `${product.category ?? ""} ${product.item_class ?? ""}`.toUpperCase();
  return /ACC|ARMOR|ACCESS|CHEM|OIL|FLUID|MAJIC|HERCUL|MIZ/.test(blob);
}

function scoreCandidate(
  product: InventoryProduct,
  parsed: ParsedProductFilename
): MatchCandidate | null {
  const name = product.name ?? "";
  const sku = product.sku ?? "";
  const description = product.description ?? "";
  const barcode = product.barcode ?? "";
  const vendor = product.vendor_item_number ?? "";
  const nameNorm = normalizeForCompare(name);
  const descNorm = normalizeForCompare(description);
  const skuNorm = normalizeForCompare(sku);
  const barcodeNorm = normalizeForCompare(barcode);
  const vendorNorm = normalizeForCompare(vendor);
  const baseNorm = normalizeForCompare(parsed.baseModel);
  const rawNorm = normalizeForCompare(parsed.detectedIdentifier);

  if (!baseNorm && !rawNorm) {
    return null;
  }

  let score = 0;
  let reason = "";

  // Exact model token at start of name (common TB battery naming).
  const nameUpper = name.toUpperCase();
  const descUpper = description.toUpperCase();
  const rawUpper = parsed.detectedIdentifier.toUpperCase();
  const baseUpper = parsed.baseModel.toUpperCase();

  const prefixHit = (text: string, token: string) =>
    text.startsWith(`${token} `) ||
    text.startsWith(`${token}/`) ||
    text.startsWith(`${token}-`) ||
    text === token;

  if (prefixHit(nameUpper, rawUpper) || prefixHit(descUpper, rawUpper)) {
    score = 100;
    reason = "exact_name_prefix_raw";
  } else if (prefixHit(nameUpper, baseUpper) || prefixHit(descUpper, baseUpper)) {
    score = 92;
    reason = "exact_name_prefix_base";
  } else if (
    (barcodeNorm && barcodeNorm === rawNorm) ||
    (vendorNorm && vendorNorm === rawNorm)
  ) {
    score = 98;
    reason = "exact_barcode_or_vendor_id";
  } else if (
    (nameNorm.includes(rawNorm) || descNorm.includes(rawNorm)) &&
    rawNorm.length >= 4
  ) {
    score = 80;
    reason = "name_contains_raw";
  } else if (
    (nameNorm.includes(baseNorm) || descNorm.includes(baseNorm)) &&
    baseNorm.length >= 4
  ) {
    score = 70;
    reason = "name_contains_base";
  } else if (skuNorm.includes(rawNorm) && rawNorm.length >= 4) {
    score = 65;
    reason = "sku_contains_raw";
  } else {
    // Soft token overlap for accessories
    for (const token of parsed.searchTokens) {
      const tokenNorm = normalizeForCompare(token);
      if (tokenNorm.length < 4) {
        continue;
      }
      if (nameNorm.includes(tokenNorm) || descNorm.includes(tokenNorm)) {
        score = Math.max(score, Math.min(60, 20 + tokenNorm.length));
        reason = `token:${token}`;
      }
    }
  }

  if (score === 0) {
    return null;
  }

  const polarityText = `${name} ${description}`;
  if (parsed.polarity) {
    if (hasPolarityMarker(polarityText, parsed.polarity)) {
      score += 15;
      reason = `${reason}+polarity_${parsed.polarity}`;
    } else if (
      hasPolarityMarker(polarityText, parsed.polarity === "L" ? "R" : "L")
    ) {
      score -= 25;
      reason = `${reason}+wrong_polarity`;
    }
  }

  // Bank / catalogue class affinity (authoritative category, not invented SKUs).
  if (parsed.bank === "batteries") {
    if (isBatteryCatalogueRow(product)) {
      score += 8;
      reason = `${reason}+battery_class`;
    } else if (isAccessoryCatalogueRow(product)) {
      score -= 30;
      reason = `${reason}+wrong_class`;
    }
  } else if (parsed.bank === "other-products") {
    if (isAccessoryCatalogueRow(product)) {
      score += 6;
      reason = `${reason}+accessory_class`;
    } else if (isBatteryCatalogueRow(product) && score < 90) {
      score -= 15;
      reason = `${reason}+battery_class_penalty`;
    }
  }

  // Prefer active catalogue rows slightly.
  if (product.is_active === false) {
    score -= 5;
  }

  // Penalize dry-charge / recon / "DO NOT USE" when a live model match exists.
  if (/DO NOT USE|RECON|DRY CHARGE/i.test(name)) {
    score -= 20;
    reason = `${reason}+penalize_inactive_line`;
  }

  return {
    sku,
    name,
    category: product.category,
    score,
    reason,
  };
}

/**
 * Deterministic matcher. Never auto-confirms — returns suggested / ambiguous / unmatched.
 */
export function matchParsedFilename(
  parsed: ParsedProductFilename,
  catalogue: InventoryProduct[]
): ImageMatchResult {
  const scored = catalogue
    .map((product) => scoreCandidate(product, parsed))
    .filter((row): row is MatchCandidate => row !== null)
    .sort((a, b) => b.score - a.score || a.sku.localeCompare(b.sku));

  if (scored.length === 0) {
    return {
      parsed,
      matchStatus: "unmatched",
      matchMethod: null,
      matchConfidence: null,
      suggestedSku: null,
      suggestedName: null,
      alternativeSkus: [],
      matchNotes: "No inventory rows matched detected identifier tokens.",
    };
  }

  const top = scored[0];
  // Ambiguous only when another candidate is within 10 points of the leader.
  // Distant secondary hits (e.g. dry-charge / Ameco at -20) must not block a
  // clear deterministic leader.
  const nearTop = scored.filter(
    (row) => row.score >= top.score - 10 && row.sku !== top.sku
  );

  if (top.score < 55) {
    return {
      parsed,
      matchStatus: "unmatched",
      matchMethod: top.reason,
      matchConfidence: "low",
      suggestedSku: null,
      suggestedName: null,
      alternativeSkus: scored.slice(0, 5).map((row) => ({
        sku: row.sku,
        name: row.name,
        reason: row.reason,
      })),
      matchNotes: `Weak scores only (best ${top.score}). Manual match required.`,
    };
  }

  if (nearTop.length > 0) {
    const productLineClash = nearTop.some((row) => {
      const a = top.name.toUpperCase();
      const b = row.name.toUpperCase();
      return (
        (a.includes("TAXI") && b.includes("PERMALIFE")) ||
        (a.includes("PERMALIFE") && b.includes("TAXI")) ||
        (a.includes("AMECO") !== b.includes("AMECO") &&
          normalizeForCompare(a).includes(normalizeForCompare(parsed.baseModel)))
      );
    });

    return {
      parsed,
      matchStatus: "ambiguous",
      matchMethod: top.reason,
      matchConfidence: top.score >= 90 ? "medium" : "low",
      suggestedSku: top.sku,
      suggestedName: top.name,
      alternativeSkus: scored.slice(0, 8).map((row) => ({
        sku: row.sku,
        name: row.name,
        reason: `${row.reason} (score ${row.score})`,
      })),
      matchNotes: productLineClash
        ? `Multiple product lines share model "${parsed.detectedIdentifier}" (e.g. Taxi vs Permalife / Ameco). Operator must choose the correct line — do not auto-confirm.`
        : `Multiple plausible SKUs within 10 points for "${parsed.detectedIdentifier}".`,
    };
  }

  return {
    parsed,
    matchStatus: "suggested",
    matchMethod: top.reason,
    matchConfidence: top.score >= 95 ? "high" : top.score >= 80 ? "medium" : "low",
    suggestedSku: top.sku,
    suggestedName: top.name,
    alternativeSkus: scored.slice(1, 5).map((row) => ({
      sku: row.sku,
      name: row.name,
      reason: `${row.reason} (score ${row.score})`,
    })),
    matchNotes:
      top.score >= 95
        ? "High-confidence deterministic suggestion — confirm before advertising use."
        : "Suggested match — confirm before advertising use.",
  };
}

const STALE_SUGGESTION_METADATA_RE =
  /\b(suggested match|deterministic suggestion|confirm before advertising use|confirm before use|pending confirmation|do not auto-confirm|multiple plausible skus|unmatched)\b/i;

/**
 * Strip stale auto-match / pending-confirmation notes from a confirmed product
 * photograph's description so ideation prompts and briefs never mistake a
 * confirmed photo for an unconfirmed suggestion.
 */
export function sanitizeConfirmedPhotoDescription(
  description: string | null | undefined
): string | null {
  if (!description) return null;
  const trimmed = description.trim();
  if (!trimmed) return null;
  if (STALE_SUGGESTION_METADATA_RE.test(trimmed)) {
    return null;
  }
  return trimmed;
}

export async function matchStoragePath(
  storagePath: string
): Promise<ImageMatchResult> {
  const parsed = parseProductFilename(storagePath);
  const catalogue = await loadInventoryCatalogue();
  return matchParsedFilename(parsed, catalogue);
}

/**
 * Resolve a confirmed primary photo for an inventory SKU.
 * Only confirmed + active + ready images are eligible for AI use.
 */
export async function resolvePrimaryPhotoForSku(
  companyId: string,
  sku: string
): Promise<{
  id: string;
  name: string;
  photo_url: string;
  optimized_url: string | null;
  sku: string;
} | null> {
  const admin = createAdminClient();
  const { data, error } = await admin
    .from("product_photos")
    .select("id, name, photo_url, optimized_url, sku, role, active, match_status, processing_status")
    .eq("company_id", companyId)
    .eq("sku", sku)
    .eq("active", true)
    .eq("match_status", "confirmed")
    .order("role", { ascending: true })
    .order("sort_order", { ascending: true })
    .order("created_at", { ascending: true });

  if (error) {
    throw new Error(`Failed to resolve primary photo: ${error.message}`);
  }

  const rows = data ?? [];
  const ready = rows.filter(
    (row) =>
      row.processing_status === "ready" ||
      row.processing_status === "pending" ||
      !row.processing_status
  );
  const primary =
    ready.find((row) => row.role === "primary") ?? ready[0] ?? null;

  if (!primary) {
    return null;
  }

  return {
    id: primary.id,
    name: primary.name,
    photo_url: primary.optimized_url || primary.photo_url,
    optimized_url: primary.optimized_url,
    sku: primary.sku ?? sku,
  };
}
