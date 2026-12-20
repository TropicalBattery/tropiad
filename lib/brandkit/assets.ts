import type { Json } from "@/lib/supabase/types";

export const BRAND_ASSETS_BUCKET = "brand-assets" as const;
export const BRAND_VOICE_FOLDER = "brand-voice" as const;

/** Vercel rejects request bodies over ~4.5 MB, so every upload request must stay below it. */
export const MAX_BRANDKIT_FILE_BYTES = 4 * 1024 * 1024;
export const MAX_REFERENCE_IMAGES = 20;

export type ReferenceImage = {
  path: string;
  filename: string;
};

export const BRAND_VOICE_DOC_SUMMARY_STATUSES = ["pending", "ready", "failed"] as const;
export type BrandVoiceDocSummaryStatus = (typeof BRAND_VOICE_DOC_SUMMARY_STATUSES)[number];

export type BrandVoiceDocState = {
  brand_voice_doc_path: string | null;
  brand_voice_doc_filename: string | null;
  brand_voice_doc_summary: string | null;
  brand_voice_doc_summary_status: BrandVoiceDocSummaryStatus | null;
  brand_voice_doc_summarized_at: string | null;
};

/** Upload/remove/analyse response: persisted state plus the latest analysis failure reason, if any. */
export type BrandVoiceDocResponse = BrandVoiceDocState & {
  summary_error: string | null;
};

export const EMPTY_BRAND_VOICE_DOC_STATE: BrandVoiceDocState = {
  brand_voice_doc_path: null,
  brand_voice_doc_filename: null,
  brand_voice_doc_summary: null,
  brand_voice_doc_summary_status: null,
  brand_voice_doc_summarized_at: null,
};

export function parseBrandVoiceDocSummaryStatus(
  value: string | null | undefined
): BrandVoiceDocSummaryStatus | null {
  return BRAND_VOICE_DOC_SUMMARY_STATUSES.find((status) => status === value) ?? null;
}

/** File kinds Claude can read natively as document blocks. DOCX is stored but not analysed. */
export type BrandVoiceDocAnalysisKind = "pdf" | "txt";

export const BRAND_VOICE_DOC_UNSUPPORTED_ANALYSIS_MESSAGE =
  "Only PDF and TXT brand voice documents can be analysed. DOCX is stored but not analysed — upload a PDF or TXT version.";

export function brandVoiceDocAnalysisKind(filename: string): BrandVoiceDocAnalysisKind | null {
  const extension = fileExtension(filename);
  return extension === "pdf" || extension === "txt" ? extension : null;
}

export type ReferenceImagesState = {
  visual_reference_images: ReferenceImage[];
};

type AllowedTypes = Readonly<Record<string, readonly string[]>>;

export const VOICE_DOC_TYPES: AllowedTypes = {
  pdf: ["application/pdf"],
  docx: ["application/vnd.openxmlformats-officedocument.wordprocessingml.document"],
  txt: ["text/plain"],
};

export const REFERENCE_IMAGE_TYPES: AllowedTypes = {
  png: ["image/png"],
  jpg: ["image/jpeg"],
  jpeg: ["image/jpeg"],
  webp: ["image/webp"],
};

export const VOICE_DOC_ACCEPT = ".pdf,.docx,.txt";
export const REFERENCE_IMAGE_ACCEPT = "image/png,image/jpeg,image/webp";

function fileExtension(filename: string): string {
  const dot = filename.lastIndexOf(".");
  return dot >= 0 ? filename.slice(dot + 1).toLowerCase() : "";
}

/**
 * Returns the canonical content type when the file's extension and MIME type are
 * allowed, otherwise null. Browsers sometimes report an empty or generic MIME type
 * for documents, so an allowed extension with an empty/octet-stream type passes.
 */
export function resolveAllowedContentType(
  file: { name: string; type: string },
  allowed: AllowedTypes
): string | null {
  const mimes = allowed[fileExtension(file.name)];
  if (!mimes) {
    return null;
  }
  if (mimes.includes(file.type)) {
    return file.type;
  }
  if (file.type === "" || file.type === "application/octet-stream") {
    return mimes[0] ?? null;
  }
  return null;
}

export function validateBrandkitFile(
  file: { name: string; type: string; size: number },
  allowed: AllowedTypes,
  label: string
): { ok: true; contentType: string } | { ok: false; error: string } {
  const contentType = resolveAllowedContentType(file, allowed);
  if (!contentType) {
    const extensions = Object.keys(allowed)
      .map((ext) => ext.toUpperCase())
      .join(", ");
    return { ok: false, error: `${label} must be one of: ${extensions}.` };
  }
  if (file.size === 0) {
    return { ok: false, error: `${label} "${file.name}" is empty.` };
  }
  if (file.size > MAX_BRANDKIT_FILE_BYTES) {
    return {
      ok: false,
      error: `${label} "${file.name}" is larger than ${MAX_BRANDKIT_FILE_BYTES / (1024 * 1024)} MB.`,
    };
  }
  return { ok: true, contentType };
}

function sanitizeFilename(filename: string): string {
  const cleaned = filename
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^[-.]+|[-.]+$/g, "");
  return (cleaned || "file").slice(-80);
}

export function buildBrandVoiceObjectPath(companySlug: string, filename: string): string {
  return `${companySlug}/${BRAND_VOICE_FOLDER}/${crypto.randomUUID()}-${sanitizeFilename(filename)}`;
}

export function brandAssetPublicUrl(path: string): string {
  const base = process.env.NEXT_PUBLIC_SUPABASE_URL ?? "";
  const encoded = path.split("/").map(encodeURIComponent).join("/");
  return `${base}/storage/v1/object/public/${BRAND_ASSETS_BUCKET}/${encoded}`;
}

export function parseReferenceImages(value: Json | null | undefined): ReferenceImage[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.flatMap((item) => {
    if (
      item &&
      typeof item === "object" &&
      !Array.isArray(item) &&
      typeof item.path === "string" &&
      typeof item.filename === "string"
    ) {
      return [{ path: item.path, filename: item.filename }];
    }
    return [];
  });
}
