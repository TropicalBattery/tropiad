import sharp from "sharp";

import {
  ImageProviderError,
  type FreeformImageRequest,
  type ImageGenerationResult,
} from "@/lib/creative/image-providers/types";
import { sanitizeProviderMessage } from "@/lib/creative/image-providers/sanitize";

export const CLOUDFLARE_FLUX_SCHNELL_MODEL =
  "@cf/black-forest-labs/flux-1-schnell";

/** Neurons for flux-1-schnell: 4.80 / 512² tile + 9.60 / step (Cloudflare pricing docs). */
export function estimateCloudflareFluxNeurons(params: {
  steps: number;
  /** Approximate output tiles at 512²; default 1 when dimensions unknown. */
  tiles?: number;
}): number {
  const tiles = Math.max(1, params.tiles ?? 1);
  const steps = Math.min(8, Math.max(1, params.steps));
  return tiles * 4.8 + steps * 9.6;
}

export function estimateCloudflarePayableUsd(params: {
  neurons: number;
  freeOnly: boolean;
}): { estimatedCostUsd: number; costIsEstimated: boolean } {
  // Within free allocation, payable cost is treated as $0 (estimated).
  if (params.freeOnly) {
    return { estimatedCostUsd: 0, costIsEstimated: true };
  }
  // Paid overage: $0.011 / 1,000 neurons — only if free-only is disabled.
  return {
    estimatedCostUsd: (params.neurons / 1000) * 0.011,
    costIsEstimated: true,
  };
}

function getCloudflareConfig() {
  const accountId = process.env.CLOUDFLARE_ACCOUNT_ID?.trim();
  const token = process.env.CLOUDFLARE_API_TOKEN?.trim();
  const model =
    process.env.CREATIVE_CLOUDFLARE_MODEL?.trim() || CLOUDFLARE_FLUX_SCHNELL_MODEL;
  const stepsRaw = Number(process.env.CREATIVE_CLOUDFLARE_STEPS ?? "4");
  const steps = Number.isFinite(stepsRaw)
    ? Math.min(8, Math.max(1, Math.round(stepsRaw)))
    : 4;
  return { accountId, token, model, steps };
}

export function cloudflareCredentialsPresent(): boolean {
  const { accountId, token } = getCloudflareConfig();
  return Boolean(accountId && token);
}

function classifyCloudflareHttp(
  status: number,
  bodyText: string
): Pick<ImageProviderError, "code" | "retrySafe"> {
  const lower = bodyText.toLowerCase();
  if (status === 401 || status === 403) {
    return { code: "auth", retrySafe: false };
  }
  if (
    status === 429 ||
    lower.includes("quota") ||
    lower.includes("rate limit") ||
    lower.includes("neuron") ||
    lower.includes("daily limit")
  ) {
    return { code: "quota", retrySafe: false };
  }
  if (
    status === 402 ||
    lower.includes("billing") ||
    lower.includes("payment") ||
    lower.includes("upgrade")
  ) {
    return { code: "billing", retrySafe: false };
  }
  if (status >= 400 && status < 500) {
    return { code: "invalid_request", retrySafe: false };
  }
  if (status >= 500) {
    // Ambiguous — request may have executed server-side.
    return { code: "ambiguous_network", retrySafe: false };
  }
  return { code: "unknown", retrySafe: false };
}

function decodeBase64Image(imageField: string): Buffer {
  const cleaned = imageField.replace(/^data:image\/[a-zA-Z+]+;base64,/, "").trim();
  if (!cleaned) {
    throw new ImageProviderError("Cloudflare returned an empty image payload.", {
      code: "invalid_image",
      provider: "cloudflare",
    });
  }
  try {
    return Buffer.from(cleaned, "base64");
  } catch (error) {
    throw new ImageProviderError("Cloudflare image Base64 could not be decoded.", {
      code: "invalid_image",
      provider: "cloudflare",
      cause: error,
    });
  }
}

async function validateImageBuffer(buffer: Buffer): Promise<{
  buffer: Buffer;
  width: number | null;
  height: number | null;
  mimeType: string;
}> {
  if (!buffer.length) {
    throw new ImageProviderError("Cloudflare image buffer was empty.", {
      code: "invalid_image",
      provider: "cloudflare",
    });
  }
  try {
    const meta = await sharp(buffer).metadata();
    if (!meta.format) {
      throw new Error("Unrecognized image format.");
    }
    const jpeg =
      meta.format === "jpeg"
        ? buffer
        : await sharp(buffer).jpeg({ quality: 90 }).toBuffer();
    return {
      buffer: jpeg,
      width: meta.width ?? null,
      height: meta.height ?? null,
      mimeType: "image/jpeg",
    };
  } catch (error) {
    throw new ImageProviderError(
      `Cloudflare response was not a valid image (${error instanceof Error ? error.message : String(error)}).`,
      { code: "invalid_image", provider: "cloudflare", cause: error }
    );
  }
}

/**
 * Generate a still via Cloudflare Workers AI REST (no Worker deploy required).
 * Supported body: { prompt, steps?, seed? } — no aspect_ratio/width/height.
 */
export async function generateCloudflareFluxSchnell(
  request: FreeformImageRequest
): Promise<ImageGenerationResult> {
  const { accountId, token, model, steps: defaultSteps } = getCloudflareConfig();
  if (!accountId || !token) {
    throw new ImageProviderError(
      "Cloudflare credentials missing (CLOUDFLARE_ACCOUNT_ID / CLOUDFLARE_API_TOKEN).",
      { code: "auth", provider: "cloudflare" }
    );
  }

  const steps = request.steps ?? defaultSteps;
  const url = `https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/run/${model}`;
  const body: Record<string, unknown> = {
    prompt: request.prompt.slice(0, 2048),
    steps,
  };
  if (typeof request.seed === "number" && Number.isFinite(request.seed)) {
    body.seed = Math.abs(Math.floor(request.seed));
  }

  const started = Date.now();
  let response: Response;
  try {
    response = await fetch(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
    });
  } catch (error) {
    throw new ImageProviderError(
      `Cloudflare network error: ${sanitizeProviderMessage(
        error instanceof Error ? error.message : String(error)
      )}`,
      {
        code: "ambiguous_network",
        provider: "cloudflare",
        retrySafe: false,
        cause: error,
      }
    );
  }

  const requestId =
    response.headers.get("cf-ray") ||
    response.headers.get("request-id") ||
    null;
  const rawText = await response.text();
  const sanitizedBody = sanitizeProviderMessage(rawText).slice(0, 600);

  if (!response.ok) {
    const classified = classifyCloudflareHttp(response.status, rawText);
    throw new ImageProviderError(
      `Cloudflare image generation failed (HTTP ${response.status}): ${sanitizedBody}`,
      {
        code: classified.code,
        provider: "cloudflare",
        httpStatus: response.status,
        requestId,
        retrySafe: classified.retrySafe,
      }
    );
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText) as unknown;
  } catch {
    throw new ImageProviderError(
      "Cloudflare returned a non-JSON success body.",
      {
        code: "invalid_image",
        provider: "cloudflare",
        httpStatus: response.status,
        requestId,
      }
    );
  }

  const record = parsed as {
    success?: boolean;
    result?: { image?: string } | string;
    errors?: Array<{ code?: number; message?: string }>;
    image?: string;
  };

  if (record.success === false) {
    const errMsg = record.errors?.map((e) => e.message).filter(Boolean).join("; ") ||
      sanitizedBody;
    throw new ImageProviderError(`Cloudflare API reported failure: ${errMsg}`, {
      code: "invalid_request",
      provider: "cloudflare",
      httpStatus: response.status,
      providerCode: record.errors?.[0]?.code != null ? String(record.errors[0].code) : null,
      requestId,
    });
  }

  const imageField =
    typeof record.result === "object" && record.result && "image" in record.result
      ? record.result.image
      : typeof record.result === "string"
        ? record.result
        : record.image;

  if (typeof imageField !== "string" || !imageField) {
    throw new ImageProviderError(
      "Cloudflare response missing Base64 image field.",
      {
        code: "invalid_image",
        provider: "cloudflare",
        httpStatus: response.status,
        requestId,
      }
    );
  }

  const decoded = decodeBase64Image(imageField);
  const validated = await validateImageBuffer(decoded);
  const neurons = estimateCloudflareFluxNeurons({
    steps,
    tiles: Math.max(
      1,
      Math.ceil(((validated.width ?? 512) * (validated.height ?? 512)) / (512 * 512))
    ),
  });
  const freeOnly = process.env.CREATIVE_CLOUDFLARE_FREE_ONLY !== "false";
  const cost = estimateCloudflarePayableUsd({ neurons, freeOnly });

  return {
    status: "succeeded",
    provider: "cloudflare",
    model,
    imageBuffer: validated.buffer,
    width: validated.width,
    height: validated.height,
    mimeType: validated.mimeType,
    requestId,
    durationMs: Date.now() - started,
    estimatedCostUsd: cost.estimatedCostUsd,
    costIsEstimated: cost.costIsEstimated,
    usage: { neurons_estimated: neurons, steps, free_only: freeOnly },
  };
}

/** Read-only credential / model availability probe — never runs generation. */
export async function probeCloudflareWorkersAi(): Promise<{
  credentialsPresent: boolean;
  tokenActive: boolean | null;
  fluxSchnellListed: boolean | null;
  accountReadAuthorized: boolean | null;
  detail: string;
}> {
  const { accountId, token } = getCloudflareConfig();
  if (!accountId || !token) {
    return {
      credentialsPresent: false,
      tokenActive: null,
      fluxSchnellListed: null,
      accountReadAuthorized: null,
      detail: "CLOUDFLARE_ACCOUNT_ID or CLOUDFLARE_API_TOKEN missing.",
    };
  }

  const headers = {
    Authorization: `Bearer ${token}`,
    Accept: "application/json",
  };

  let tokenActive: boolean | null = null;
  try {
    const verify = await fetch("https://api.cloudflare.com/client/v4/user/tokens/verify", {
      headers,
    });
    const body = (await verify.json()) as { success?: boolean; result?: { status?: string } };
    tokenActive = Boolean(verify.ok && body.success && body.result?.status === "active");
  } catch {
    tokenActive = null;
  }

  let fluxSchnellListed: boolean | null = null;
  try {
    const models = await fetch(
      `https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/models/search`,
      { headers }
    );
    if (models.ok) {
      const body = (await models.json()) as {
        result?: Array<{ name?: string }>;
      };
      fluxSchnellListed = Boolean(
        body.result?.some((m) => m.name === CLOUDFLARE_FLUX_SCHNELL_MODEL)
      );
    } else {
      fluxSchnellListed = null;
    }
  } catch {
    fluxSchnellListed = null;
  }

  let accountReadAuthorized: boolean | null = null;
  try {
    const acct = await fetch(
      `https://api.cloudflare.com/client/v4/accounts/${accountId}`,
      { headers }
    );
    accountReadAuthorized = acct.ok;
  } catch {
    accountReadAuthorized = null;
  }

  return {
    credentialsPresent: true,
    tokenActive,
    fluxSchnellListed,
    accountReadAuthorized,
    detail:
      "Token verify and Workers AI model search completed without running generation. Account plan/billing endpoints were not authorized for this token.",
  };
}
