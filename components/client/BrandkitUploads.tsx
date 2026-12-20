"use client";

import { CircleAlert, CircleCheck, FileText, Loader2, Upload, X } from "lucide-react";
import { useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import {
  BRAND_VOICE_DOC_UNSUPPORTED_ANALYSIS_MESSAGE,
  brandAssetPublicUrl,
  brandVoiceDocAnalysisKind,
  MAX_REFERENCE_IMAGES,
  REFERENCE_IMAGE_ACCEPT,
  REFERENCE_IMAGE_TYPES,
  validateBrandkitFile,
  VOICE_DOC_ACCEPT,
  VOICE_DOC_TYPES,
  type BrandVoiceDocResponse,
  type BrandVoiceDocState,
  type ReferenceImage,
  type ReferenceImagesState,
} from "@/lib/brandkit/assets";

type ApiPayload<T> = { data: T | null; error: string | null };

const OUTLINE_BUTTON =
  "border-[#E5E7EB] dark:border-[#2a2a2a] bg-transparent text-[#374151] dark:text-slate-300 hover:bg-[#FDF2F2] dark:hover:bg-[#f8fafc] dark:bg-[#1f1f1f]";

async function readPayload<T>(response: Response, fallback: string): Promise<T> {
  const payload = (await response.json().catch(() => null)) as ApiPayload<T> | null;
  if (!response.ok || !payload?.data) {
    throw new Error(payload?.error ?? fallback);
  }
  return payload.data;
}

function InlineError({ messages }: { messages: string[] }) {
  if (messages.length === 0) {
    return null;
  }
  return (
    <div role="alert" className="space-y-1">
      {messages.map((message, index) => (
        <p key={`${message}-${index}`} className="text-sm text-rose-600 dark:text-rose-400">
          {message}
        </p>
      ))}
    </div>
  );
}

function toDocState(response: BrandVoiceDocResponse): BrandVoiceDocState {
  return {
    brand_voice_doc_path: response.brand_voice_doc_path,
    brand_voice_doc_filename: response.brand_voice_doc_filename,
    brand_voice_doc_summary: response.brand_voice_doc_summary,
    brand_voice_doc_summary_status: response.brand_voice_doc_summary_status,
    brand_voice_doc_summarized_at: response.brand_voice_doc_summarized_at,
  };
}

function VoiceDocAnalysisStatus({
  state,
  analysing,
  disabled,
  summaryError,
  onRetry,
}: {
  state: BrandVoiceDocState;
  analysing: boolean;
  disabled: boolean;
  summaryError: string | null;
  onRetry: () => void;
}) {
  const path = state.brand_voice_doc_path;
  if (!path) {
    return null;
  }
  const analysable =
    brandVoiceDocAnalysisKind(state.brand_voice_doc_filename ?? path) !== null;
  const status = state.brand_voice_doc_summary_status;

  const retryButton = (label: string) => (
    <button
      type="button"
      onClick={onRetry}
      disabled={disabled}
      className="font-medium text-violet-600 underline-offset-2 hover:underline disabled:opacity-50 dark:text-violet-400"
    >
      {label}
    </button>
  );

  if (analysing) {
    return (
      <p className="flex items-center gap-2 text-sm text-slate-600 dark:text-slate-400" role="status">
        <Loader2 className="h-4 w-4 animate-spin text-violet-500" />
        Analysing…
      </p>
    );
  }

  if (status === "ready") {
    return (
      <div className="space-y-2">
        <p className="flex items-center gap-2 text-sm text-emerald-700 dark:text-emerald-400">
          <CircleCheck className="h-4 w-4" />
          Analysed — used as voice guidance in AI generation
        </p>
        {state.brand_voice_doc_summary ? (
          <details className="rounded-lg border border-[#E5E7EB] px-3 py-2 text-sm dark:border-[#2a2a2a]">
            <summary className="cursor-pointer text-[#374151] dark:text-slate-300">
              View AI summary
            </summary>
            <p className="mt-2 whitespace-pre-wrap text-slate-600 dark:text-slate-400">
              {state.brand_voice_doc_summary}
            </p>
          </details>
        ) : null}
      </div>
    );
  }

  if (!analysable) {
    return (
      <p className="flex items-start gap-2 text-sm text-amber-700 dark:text-amber-400">
        <CircleAlert className="mt-0.5 h-4 w-4 shrink-0" />
        {BRAND_VOICE_DOC_UNSUPPORTED_ANALYSIS_MESSAGE}
      </p>
    );
  }

  if (status === "failed") {
    return (
      <div className="space-y-1">
        <p className="flex items-center gap-2 text-sm text-rose-600 dark:text-rose-400">
          <CircleAlert className="h-4 w-4" />
          Failed — {retryButton("retry")}
        </p>
        {summaryError ? (
          <p className="text-xs text-slate-500">{summaryError}</p>
        ) : null}
      </div>
    );
  }

  if (status === "pending") {
    return (
      <p className="flex items-center gap-2 text-sm text-slate-600 dark:text-slate-400">
        <Loader2 className="h-4 w-4 text-violet-500" />
        Analysing… (taking longer than expected? {retryButton("retry")})
      </p>
    );
  }

  return (
    <p className="flex items-center gap-2 text-sm text-slate-600 dark:text-slate-400">
      <CircleAlert className="h-4 w-4" />
      Not analysed yet — {retryButton("analyse now")}
    </p>
  );
}

export function BrandVoiceDocUpload({
  companySlug,
  state,
  onChange,
}: {
  companySlug: string;
  state: BrandVoiceDocState;
  onChange: (state: BrandVoiceDocState) => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState<"upload" | "remove" | "analyse" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [summaryError, setSummaryError] = useState<string | null>(null);
  const endpoint = `/api/dashboard/${companySlug}/settings/brand-voice-doc`;
  const path = state.brand_voice_doc_path;
  const filename = state.brand_voice_doc_filename;

  function applyResponse(response: BrandVoiceDocResponse) {
    setSummaryError(response.summary_error);
    onChange(toDocState(response));
  }

  async function upload(file: File) {
    setError(null);
    setSummaryError(null);
    const validation = validateBrandkitFile(file, VOICE_DOC_TYPES, "Brand voice document");
    if (!validation.ok) {
      setError(validation.error);
      return;
    }

    setBusy("upload");
    try {
      const formData = new FormData();
      formData.append("file", file);
      const response = await fetch(endpoint, { method: "POST", body: formData });
      applyResponse(
        await readPayload<BrandVoiceDocResponse>(response, "Failed to upload brand voice document.")
      );
    } catch (uploadError) {
      setError(
        uploadError instanceof Error
          ? uploadError.message
          : "Failed to upload brand voice document."
      );
    } finally {
      setBusy(null);
      if (inputRef.current) {
        inputRef.current.value = "";
      }
    }
  }

  async function remove() {
    setError(null);
    setSummaryError(null);
    setBusy("remove");
    try {
      const response = await fetch(endpoint, { method: "DELETE" });
      applyResponse(
        await readPayload<BrandVoiceDocResponse>(response, "Failed to remove brand voice document.")
      );
    } catch (removeError) {
      setError(
        removeError instanceof Error
          ? removeError.message
          : "Failed to remove brand voice document."
      );
    } finally {
      setBusy(null);
    }
  }

  async function analyse() {
    setError(null);
    setSummaryError(null);
    setBusy("analyse");
    try {
      const response = await fetch(`${endpoint}/summarize`, { method: "POST" });
      applyResponse(
        await readPayload<BrandVoiceDocResponse>(response, "Failed to analyse brand voice document.")
      );
    } catch (analyseError) {
      setError(
        analyseError instanceof Error
          ? analyseError.message
          : "Failed to analyse brand voice document."
      );
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="space-y-3">
      <div>
        <p className="text-xs uppercase tracking-wider text-[#9ca3af] dark:text-slate-500">
          Brand voice document file
        </p>
        <p className="mt-1 text-xs text-slate-500">
          PDF, DOCX, or TXT up to 4 MB. Saved immediately. PDF and TXT are analysed once on
          upload and used as voice guidance in AI generation; DOCX is stored but not analysed.
        </p>
      </div>
      {path ? (
        <div className="flex items-center justify-between gap-3 rounded-lg border border-[#E5E7EB] bg-[#f8fafc] px-3 py-2 dark:border-[#2a2a2a] dark:bg-[#0a0a0a]">
          <a
            href={brandAssetPublicUrl(path)}
            target="_blank"
            rel="noreferrer"
            className="flex min-w-0 items-center gap-2 text-sm text-[#374151] hover:underline dark:text-slate-300"
          >
            <FileText className="h-4 w-4 shrink-0 text-violet-500" />
            <span className="truncate">{filename ?? path.split("/").pop()}</span>
          </a>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => void remove()}
            disabled={busy !== null}
            className="shrink-0 text-[#9ca3af] hover:text-rose-600 dark:text-slate-500"
          >
            {busy === "remove" ? <Loader2 className="h-4 w-4 animate-spin" /> : <X className="h-4 w-4" />}
            <span className="ml-1">Remove</span>
          </Button>
        </div>
      ) : (
        <p className="text-sm italic text-slate-600">No document uploaded</p>
      )}
      <VoiceDocAnalysisStatus
        state={state}
        analysing={busy === "upload" || busy === "analyse"}
        disabled={busy !== null}
        summaryError={summaryError}
        onRetry={() => void analyse()}
      />
      <input
        ref={inputRef}
        type="file"
        accept={VOICE_DOC_ACCEPT}
        className="hidden"
        onChange={(event) => {
          const file = event.target.files?.[0];
          if (file) {
            void upload(file);
          }
        }}
      />
      <Button
        type="button"
        variant="outline"
        onClick={() => inputRef.current?.click()}
        disabled={busy !== null}
        className={OUTLINE_BUTTON}
      >
        {busy === "upload" ? (
          <>
            <Loader2 className="mr-2 h-4 w-4 animate-spin" />
            Uploading and analysing...
          </>
        ) : (
          <>
            <Upload className="mr-2 h-4 w-4" />
            {path ? "Replace document" : "Upload document"}
          </>
        )}
      </Button>
      <InlineError messages={error ? [error] : []} />
    </div>
  );
}

export function ReferenceImagesUpload({
  companySlug,
  images,
  onChange,
}: {
  companySlug: string;
  images: ReferenceImage[];
  onChange: (images: ReferenceImage[]) => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [uploadingCount, setUploadingCount] = useState(0);
  const [removingPath, setRemovingPath] = useState<string | null>(null);
  const [errors, setErrors] = useState<string[]>([]);
  const endpoint = `/api/dashboard/${companySlug}/settings/reference-images`;
  const busy = uploadingCount > 0 || removingPath !== null;

  async function uploadAll(fileList: FileList) {
    const files = Array.from(fileList);
    const nextErrors: string[] = [];
    const accepted: File[] = [];

    for (const file of files) {
      const validation = validateBrandkitFile(file, REFERENCE_IMAGE_TYPES, "Reference image");
      if (validation.ok) {
        accepted.push(file);
      } else {
        nextErrors.push(validation.error);
      }
    }

    const room = MAX_REFERENCE_IMAGES - images.length;
    if (accepted.length > room) {
      nextErrors.push(
        `Only ${Math.max(room, 0)} more reference image(s) allowed (limit ${MAX_REFERENCE_IMAGES}).`
      );
      accepted.splice(Math.max(room, 0));
    }

    setErrors(nextErrors);

    // One file per request keeps each body under the hosting request-size limit.
    for (let index = 0; index < accepted.length; index += 1) {
      const file = accepted[index];
      setUploadingCount(accepted.length - index);
      try {
        const formData = new FormData();
        formData.append("files", file);
        const response = await fetch(endpoint, { method: "POST", body: formData });
        const result = await readPayload<ReferenceImagesState>(
          response,
          `Failed to upload "${file.name}".`
        );
        onChange(result.visual_reference_images);
      } catch (uploadError) {
        const message =
          uploadError instanceof Error ? uploadError.message : `Failed to upload "${file.name}".`;
        setErrors((current) => [...current, message]);
      }
    }

    setUploadingCount(0);
    if (inputRef.current) {
      inputRef.current.value = "";
    }
  }

  async function remove(image: ReferenceImage) {
    setErrors([]);
    setRemovingPath(image.path);
    try {
      const response = await fetch(endpoint, {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path: image.path }),
      });
      const result = await readPayload<ReferenceImagesState>(
        response,
        "Failed to remove reference image."
      );
      onChange(result.visual_reference_images);
    } catch (removeError) {
      setErrors([
        removeError instanceof Error ? removeError.message : "Failed to remove reference image.",
      ]);
    } finally {
      setRemovingPath(null);
    }
  }

  return (
    <div className="space-y-3">
      <div>
        <p className="text-xs uppercase tracking-wider text-[#9ca3af] dark:text-slate-500">
          Reference images
        </p>
        <p className="mt-1 text-xs text-slate-500">
          PNG, JPG, or WEBP up to 4 MB each, max {MAX_REFERENCE_IMAGES}. Saved immediately.
        </p>
      </div>
      {images.length > 0 ? (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-6">
          {images.map((image) => (
            <div
              key={image.path}
              className="group relative overflow-hidden rounded-lg border border-[#E5E7EB] bg-[#f8fafc] dark:border-[#2a2a2a] dark:bg-[#0a0a0a]"
            >
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={brandAssetPublicUrl(image.path)}
                alt={image.filename}
                className="aspect-square w-full object-cover"
              />
              <p className="truncate px-2 py-1 text-xs text-slate-600 dark:text-slate-400">
                {image.filename}
              </p>
              <button
                type="button"
                aria-label={`Remove ${image.filename}`}
                onClick={() => void remove(image)}
                disabled={busy}
                className="absolute right-1 top-1 rounded-full bg-white/90 p-1 text-slate-600 shadow hover:text-rose-600 disabled:opacity-50 dark:bg-black/70 dark:text-slate-300"
              >
                {removingPath === image.path ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <X className="h-3.5 w-3.5" />
                )}
              </button>
            </div>
          ))}
        </div>
      ) : (
        <p className="text-sm italic text-slate-600">No reference images uploaded</p>
      )}
      <input
        ref={inputRef}
        type="file"
        accept={REFERENCE_IMAGE_ACCEPT}
        multiple
        className="hidden"
        onChange={(event) => {
          if (event.target.files && event.target.files.length > 0) {
            void uploadAll(event.target.files);
          }
        }}
      />
      <Button
        type="button"
        variant="outline"
        onClick={() => inputRef.current?.click()}
        disabled={busy || images.length >= MAX_REFERENCE_IMAGES}
        className={OUTLINE_BUTTON}
      >
        {uploadingCount > 0 ? (
          <>
            <Loader2 className="mr-2 h-4 w-4 animate-spin" />
            Uploading ({uploadingCount} left)...
          </>
        ) : (
          <>
            <Upload className="mr-2 h-4 w-4" />
            Add images
          </>
        )}
      </Button>
      <InlineError messages={errors} />
    </div>
  );
}
