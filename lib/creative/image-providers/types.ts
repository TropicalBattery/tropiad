export type ImageProviderId = "cloudflare" | "replicate" | "replicate-kontext";

export type ImageGenerationStatus =
  | "succeeded"
  | "failed"
  | "skipped"
  | "fallback_attempted";

export type ImageProviderErrorCode =
  | "auth"
  | "billing"
  | "quota"
  | "invalid_request"
  | "timeout"
  | "invalid_image"
  | "network"
  | "ambiguous_network"
  | "disabled"
  | "budget"
  | "unknown";

export type ImageGenerationResult = {
  status: "succeeded";
  provider: ImageProviderId;
  model: string;
  imageBuffer: Buffer;
  width: number | null;
  height: number | null;
  mimeType: string;
  requestId: string | null;
  durationMs: number;
  estimatedCostUsd: number;
  costIsEstimated: boolean;
  usage: Record<string, unknown> | null;
};

export class ImageProviderError extends Error {
  readonly code: ImageProviderErrorCode;
  readonly provider: ImageProviderId | "unknown";
  readonly httpStatus: number | null;
  readonly providerCode: string | null;
  readonly requestId: string | null;
  readonly retrySafe: boolean;

  constructor(
    message: string,
    options: {
      code: ImageProviderErrorCode;
      provider?: ImageProviderId | "unknown";
      httpStatus?: number | null;
      providerCode?: string | null;
      requestId?: string | null;
      retrySafe?: boolean;
      cause?: unknown;
    }
  ) {
    super(message);
    this.name = "ImageProviderError";
    this.code = options.code;
    this.provider = options.provider ?? "unknown";
    this.httpStatus = options.httpStatus ?? null;
    this.providerCode = options.providerCode ?? null;
    this.requestId = options.requestId ?? null;
    this.retrySafe = options.retrySafe ?? false;
    if (options.cause !== undefined) {
      (this as Error & { cause?: unknown }).cause = options.cause;
    }
  }
}

export type FreeformImageRequest = {
  prompt: string;
  steps?: number;
  seed?: number;
  /** Target aspect for Sharp adaptation after generation — not sent to Cloudflare. */
  aspectRatio?: string;
  companyId: string;
  postId: string;
  runId?: string | null;
  liveUat?: boolean;
};

export type PremiumReferenceImageRequest = FreeformImageRequest & {
  inputImageUrl: string;
};
