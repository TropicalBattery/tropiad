const PERMITTED_LOCAL_BRAND_ASSETS = new Set(["/tbc-logo.png"]);

export function configuredSupabaseOrigin(): string | null {
  const raw = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim();
  if (!raw) return null;
  try {
    return new URL(raw).origin;
  } catch {
    return null;
  }
}

function pathSegments(pathname: string): string[] {
  return pathname.split("/").filter(Boolean);
}

export function isPermittedLocalBrandAsset(ref: string): boolean {
  return PERMITTED_LOCAL_BRAND_ASSETS.has(ref);
}

export function isConfiguredSupabaseStorageUrl(ref: string): boolean {
  const origin = configuredSupabaseOrigin();
  if (!origin) return false;
  try {
    const parsed = new URL(ref);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return false;
    if (parsed.origin !== origin) return false;
    return parsed.pathname.startsWith("/storage/v1/object/");
  } catch {
    return false;
  }
}

export function creativeAssetRefAllowed(params: {
  companyId: string;
  companySlug: string | null;
  ref: string;
  ownedUrls: Set<string>;
}): boolean {
  const ref = params.ref.trim();
  if (!ref) return false;
  if (/^(javascript|data|file):/i.test(ref) || ref.startsWith("//")) return false;
  if (ref.startsWith("/")) return isPermittedLocalBrandAsset(ref);

  if (!ref.startsWith("http://") && !ref.startsWith("https://")) {
    return (
      ref === params.companyId ||
      ref.startsWith(`${params.companyId}/`) ||
      Boolean(
        params.companySlug &&
          (ref === params.companySlug || ref.startsWith(`${params.companySlug}/`))
      )
    );
  }

  if (!isConfiguredSupabaseStorageUrl(ref)) return false;
  if (params.ownedUrls.has(ref)) return true;

  const segments = pathSegments(new URL(ref).pathname);
  if (segments.includes(params.companyId)) return true;
  return Boolean(params.companySlug && segments.includes(params.companySlug));
}

export function assertCreativeAssetRetrievable(ref: string | null | undefined): void {
  if (!ref) return;
  const value = ref.trim();
  if (!value) return;
  if (value.startsWith("/")) {
    if (!isPermittedLocalBrandAsset(value)) {
      throw new Error("Creative Center cannot retrieve that local asset.");
    }
    return;
  }
  if (!value.startsWith("http://") && !value.startsWith("https://")) {
    return;
  }
  if (!isConfiguredSupabaseStorageUrl(value)) {
    throw new Error("Creative Center asset retrieval is limited to configured Supabase storage.");
  }
}
