/**
 * Deterministic filename parsers for Tropical Battery product banks.
 * Battery PNGs: TBC-other-Products_NNNN_<MODEL>[-POLARITY].png
 * Other JPEGs:  TBC other Products_NNNN_<descriptor>.jpg
 */

export type ParsedProductFilename = {
  originalFilename: string;
  sequence: string | null;
  detectedIdentifier: string;
  baseModel: string;
  polarity: "L" | "R" | null;
  bank: "batteries" | "other-products" | "unknown";
  searchTokens: string[];
};

function stripExtension(filename: string): string {
  return filename.replace(/\.[^.]+$/i, "");
}

function normalizeToken(value: string): string {
  return value
    .trim()
    .replace(/_/g, " ")
    .replace(/\s+/g, " ")
    .replace(/-+$/g, "")
    .trim();
}

/**
 * Extract model / descriptor from a bank filename.
 */
export function parseProductFilename(
  storagePathOrFilename: string
): ParsedProductFilename {
  const originalFilename =
    storagePathOrFilename.split("/").pop() ?? storagePathOrFilename;
  const bank: ParsedProductFilename["bank"] = storagePathOrFilename.includes(
    "/batteries/"
  )
    ? "batteries"
    : storagePathOrFilename.includes("/other-products/")
      ? "other-products"
      : "unknown";

  const stem = stripExtension(originalFilename);

  // Batteries: ..._NNNN_MODEL
  const batteryMatch = stem.match(
    /^(?:TBC[- ]other[- ]Products)_(\d{4})_(.+)$/i
  );
  // Other products use space: "TBC other Products_NNNN_desc"
  const otherMatch =
    batteryMatch ??
    stem.match(/^(?:TBC other Products)_(\d{4})_(.+)$/i) ??
    stem.match(/_(\d{4})_(.+)$/);

  const sequence = otherMatch?.[1] ?? null;
  const rawId = normalizeToken(otherMatch?.[2] ?? stem);

  let polarity: "L" | "R" | null = null;
  let baseModel = rawId;

  const polarityMatch = rawId.match(/^(.*?)[- ]([LR])$/i);
  if (polarityMatch) {
    baseModel = normalizeToken(polarityMatch[1]);
    polarity = polarityMatch[2].toUpperCase() as "L" | "R";
  }

  const searchTokens = buildSearchTokens(baseModel, polarity, rawId);

  return {
    originalFilename,
    sequence,
    detectedIdentifier: rawId,
    baseModel,
    polarity,
    bank,
    searchTokens,
  };
}

function buildSearchTokens(
  baseModel: string,
  polarity: "L" | "R" | null,
  rawId: string
): string[] {
  const tokens = new Set<string>();
  const add = (value: string | null | undefined) => {
    const trimmed = value?.trim();
    if (trimmed) {
      tokens.add(trimmed);
      tokens.add(trimmed.replace(/-/g, ""));
      tokens.add(trimmed.replace(/\s+/g, ""));
    }
  };

  add(rawId);
  add(baseModel);

  if (polarity) {
    add(`${baseModel}-${polarity}`);
    add(`${baseModel}${polarity}`);
    add(`${baseModel} ${polarity}`);
  }

  // Soften accessory descriptors: "wheelCovers" → "wheel covers"
  const spaced = baseModel
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/_/g, " ")
    .trim();
  if (spaced.toLowerCase() !== baseModel.toLowerCase()) {
    add(spaced);
  }

  // Common accessory aliases
  const lower = spaced.toLowerCase();
  if (lower.includes("wd-40") || lower.includes("wd40")) {
    add("WD-40");
  }
  if (lower.includes("microfiber")) {
    add("microfiber");
  }
  if (lower.includes("floor mat")) {
    add("floor mat");
  }
  if (lower.includes("wheel cover")) {
    add("wheel cover");
  }
  if (lower.includes("sun visor")) {
    add("visor");
  }
  if (lower.includes("booster cable")) {
    add("booster cable");
  }
  if (lower.includes("brake cleaner")) {
    add("brake cleaner");
  }
  if (lower.includes("coolant")) {
    add("coolant");
  }
  if (lower.includes("dot4") || lower === "dot4") {
    add("DOT4");
    add("DOT 4");
  }
  if (lower.includes("dot3") || lower.includes("dot-3")) {
    add("DOT3");
    add("DOT 3");
  }
  if (lower.includes("di water")) {
    add("distilled");
    add("DI water");
  }
  if (lower.includes("armorall") || lower.includes("armor all")) {
    add("ARMOR ALL");
  }
  if (lower.includes("bike batt")) {
    add("bike battery");
  }
  if (lower.includes("deka")) {
    add("DEKA");
  }
  if (lower.includes("washn")) {
    add("wash");
  }
  if (lower.includes("silicone")) {
    add("silicone");
  }
  if (lower.includes("epoxy")) {
    add("epoxy");
  }
  if (lower.includes("injector")) {
    add("injector");
  }
  if (lower.includes("octane")) {
    add("octane");
  }
  if (lower.includes("stop leak")) {
    add("stop leak");
  }
  if (lower.includes("power steering")) {
    add("power steering");
  }
  if (lower.includes("gas treatment")) {
    add("gas treatment");
  }
  if (lower.includes("carb")) {
    add("carb");
    add("choke");
  }
  if (lower.includes("engine oil") || lower.includes("15w40")) {
    add("15W40");
    add("engine oil");
  }
  if (lower.includes("windshield") || lower.includes("washer")) {
    add("windshield");
    add("washer");
  }
  if (lower.includes("alkaline")) {
    add("alkaline");
  }
  if (lower.includes("seat cover")) {
    add("seat cover");
  }
  if (lower.includes("tire foam")) {
    add("tire foam");
  }
  if (lower.includes("wiper")) {
    add("wiper");
    add("CURVED");
  }

  return Array.from(tokens).filter(Boolean);
}

/** Deterministic derivative object path under brand-assets. */
export function buildDerivativeStoragePath(
  prefix: string,
  originalStoragePath: string,
  extension: string
): string {
  const filename = originalStoragePath.split("/").pop() ?? "image";
  const stem = stripExtension(filename)
    .replace(/[^a-zA-Z0-9._-]+/g, "-")
    .replace(/-+/g, "-");
  const folder = originalStoragePath.includes("/batteries/")
    ? "batteries"
    : originalStoragePath.includes("/other-products/")
      ? "other-products"
      : "misc";
  return `${prefix}${folder}/${stem}.${extension.replace(/^\./, "")}`;
}
