import Replicate from "replicate";
import sharp from "sharp";

import {
  ImageProviderError,
  type FreeformImageRequest,
  type ImageGenerationResult,
  type PremiumReferenceImageRequest,
} from "@/lib/creative/image-providers/types";
import {
  formatProviderErrorForLog,
  sanitizeProviderMessage,
} from "@/lib/creative/image-providers/sanitize";

const FLUX_SCHNELL = "black-forest-labs/flux-schnell";
const FLUX_KONTEXT = "black-forest-labs/flux-kontext-pro";
const IMAGE_POLL_INTERVAL_MS = 2000;
const IMAGE_POLL_MAX_WAIT_MS = 50 * 1000;

type ReplicatePrediction = {
  id: string;
  status: string;
  output?: unknown;
  error?: unknown;
};

function getReplicateClient(): Replicate {
  const apiKey = process.env.REPLICATE_API_KEY;
  if (!apiKey) {
    throw new ImageProviderError("Missing REPLICATE_API_KEY.", {
      code: "auth",
      provider: "replicate",
    });
  }
  return new Replicate({ auth: apiKey, useFileOutput: false });
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function classifyReplicateMessage(message: string, httpStatus: number | null) {
  const lower = message.toLowerCase();
  if (httpStatus === 401 || httpStatus === 403 || lower.includes("unauthenticated")) {
    return { code: "auth" as const, retrySafe: false };
  }
  if (
    httpStatus === 402 ||
    lower.includes("insufficient credit") ||
    lower.includes("payment required") ||
    lower.includes("billing") ||
    lower.includes("add a payment") ||
    lower.includes("spend limit") ||
    lower.includes("free limit")
  ) {
    return { code: "billing" as const, retrySafe: false };
  }
  if (httpStatus === 429 || lower.includes("quota") || lower.includes("rate limit")) {
    return { code: "quota" as const, retrySafe: false };
  }
  if (lower.includes("timed out") || lower.includes("timeout")) {
    return { code: "timeout" as const, retrySafe: false };
  }
  if (httpStatus && httpStatus >= 500) {
    return { code: "ambiguous_network" as const, retrySafe: false };
  }
  if (httpStatus && httpStatus >= 400) {
    return { code: "invalid_request" as const, retrySafe: false };
  }
  return { code: "unknown" as const, retrySafe: false };
}

function extractReplicateErrorDetails(err: unknown): {
  message: string;
  httpStatus: number | null;
} {
  if (!err || typeof err !== "object") {
    return { message: sanitizeProviderMessage(String(err)), httpStatus: null };
  }
  const record = err as {
    message?: string;
    status?: number;
    response?: { status?: number };
  };
  const httpStatus =
    typeof record.status === "number"
      ? record.status
      : typeof record.response?.status === "number"
        ? record.response.status
        : null;
  const message = sanitizeProviderMessage(
    typeof record.message === "string" && record.message
      ? record.message
      : String(err)
  );
  return { message, httpStatus };
}

async function downloadImageBuffer(sourceUrl: string): Promise<Buffer> {
  const imageResponse = await fetch(sourceUrl);
  if (!imageResponse.ok) {
    throw new ImageProviderError(
      `Image download failed: provider returned status ${imageResponse.status}.`,
      { code: "invalid_image", provider: "replicate", httpStatus: imageResponse.status }
    );
  }
  const imageBuffer = Buffer.from(await imageResponse.arrayBuffer());
  if (!imageBuffer.byteLength) {
    throw new ImageProviderError("Image download failed: downloaded file was empty.", {
      code: "invalid_image",
      provider: "replicate",
    });
  }
  return imageBuffer;
}

async function resolveOutputToBuffer(output: unknown): Promise<Buffer> {
  if (typeof output === "string" && /^https?:\/\//.test(output)) {
    return downloadImageBuffer(output);
  }
  if (Array.isArray(output)) {
    for (const item of output) {
      try {
        return await resolveOutputToBuffer(item);
      } catch {
        // continue
      }
    }
  }
  if (output && typeof output === "object") {
    const fileOutput = output as { url?: () => URL | string };
    if (typeof fileOutput.url === "function") {
      const urlValue = fileOutput.url();
      const url = typeof urlValue === "string" ? urlValue : String(urlValue);
      if (/^https?:\/\//.test(url)) {
        return downloadImageBuffer(url);
      }
    }
  }
  throw new ImageProviderError("Replicate output could not be resolved to an image.", {
    code: "invalid_image",
    provider: "replicate",
  });
}

async function createAndPoll(
  model: string,
  input: Record<string, unknown>
): Promise<{ predictionId: string; output: unknown }> {
  const replicate = getReplicateClient();
  let prediction: ReplicatePrediction;
  try {
    prediction = (await replicate.predictions.create({
      model,
      input,
    })) as ReplicatePrediction;
  } catch (err: unknown) {
    const details = extractReplicateErrorDetails(err);
    console.error("[replicate] create error:", formatProviderErrorForLog({
      name: "ApiError",
      message: details.message,
      httpStatus: details.httpStatus,
      provider: "replicate",
    }));
    const classified = classifyReplicateMessage(details.message, details.httpStatus);
    throw new ImageProviderError(
      `Replicate create failed: ${details.message}`,
      {
        code: classified.code,
        provider: "replicate",
        httpStatus: details.httpStatus,
        retrySafe: classified.retrySafe,
        cause: err,
      }
    );
  }

  if (!prediction?.id) {
    throw new ImageProviderError("Replicate prediction failed: missing prediction id.", {
      code: "invalid_request",
      provider: "replicate",
    });
  }

  const deadline = Date.now() + IMAGE_POLL_MAX_WAIT_MS;
  console.log(`[replicate] prediction ${prediction.id} status: ${prediction.status}`);

  while (prediction.status === "starting" || prediction.status === "processing") {
    if (Date.now() >= deadline) {
      throw new ImageProviderError(
        `Replicate image timed out (still ${prediction.status}).`,
        {
          code: "timeout",
          provider: "replicate",
          requestId: prediction.id,
          retrySafe: false,
        }
      );
    }
    await delay(IMAGE_POLL_INTERVAL_MS);
    try {
      prediction = (await replicate.predictions.get(prediction.id)) as ReplicatePrediction;
    } catch (err: unknown) {
      const details = extractReplicateErrorDetails(err);
      console.error("[replicate] poll error:", formatProviderErrorForLog({
        name: "ApiError",
        message: details.message,
        httpStatus: details.httpStatus,
        requestId: prediction.id,
      }));
      throw new ImageProviderError(`Replicate poll failed: ${details.message}`, {
        code: "ambiguous_network",
        provider: "replicate",
        httpStatus: details.httpStatus,
        requestId: prediction.id,
        retrySafe: false,
        cause: err,
      });
    }
    console.log(`[replicate] prediction ${prediction.id} status: ${prediction.status}`);
  }

  if (
    prediction.status === "failed" ||
    prediction.status === "canceled" ||
    prediction.status === "aborted"
  ) {
    throw new ImageProviderError(
      `Replicate prediction ${prediction.status}: ${sanitizeProviderMessage(String(prediction.error ?? "unknown"))}`,
      {
        code: "unknown",
        provider: "replicate",
        requestId: prediction.id,
      }
    );
  }

  if (prediction.status !== "succeeded" || prediction.output == null) {
    throw new ImageProviderError(
      `Replicate prediction ended with status '${prediction.status}' or empty output.`,
      { code: "invalid_image", provider: "replicate", requestId: prediction.id }
    );
  }

  return { predictionId: prediction.id, output: prediction.output };
}

async function toJpegResult(
  buffer: Buffer,
  provider: "replicate" | "replicate-kontext",
  model: string,
  requestId: string,
  durationMs: number,
  estimatedCostUsd: number
): Promise<ImageGenerationResult> {
  const meta = await sharp(buffer).metadata();
  const jpeg =
    meta.format === "jpeg" ? buffer : await sharp(buffer).jpeg({ quality: 90 }).toBuffer();
  return {
    status: "succeeded",
    provider,
    model,
    imageBuffer: jpeg,
    width: meta.width ?? null,
    height: meta.height ?? null,
    mimeType: "image/jpeg",
    requestId,
    durationMs,
    estimatedCostUsd,
    costIsEstimated: true,
    usage: null,
  };
}

export async function generateReplicateFluxSchnell(
  request: FreeformImageRequest
): Promise<ImageGenerationResult> {
  const started = Date.now();
  const { predictionId, output } = await createAndPoll(FLUX_SCHNELL, {
    prompt: request.prompt,
    aspect_ratio: request.aspectRatio ?? "1:1",
    output_format: "jpg",
    output_quality: 90,
  });
  const buffer = await resolveOutputToBuffer(output);
  return toJpegResult(
    buffer,
    "replicate",
    FLUX_SCHNELL,
    predictionId,
    Date.now() - started,
    0.003
  );
}

export async function generateReplicateFluxKontext(
  request: PremiumReferenceImageRequest
): Promise<ImageGenerationResult> {
  const started = Date.now();
  const { predictionId, output } = await createAndPoll(FLUX_KONTEXT, {
    prompt: request.prompt,
    input_image: request.inputImageUrl,
    aspect_ratio: request.aspectRatio ?? "1:1",
    output_format: "jpg",
    output_quality: 90,
  });
  const buffer = await resolveOutputToBuffer(output);
  return toJpegResult(
    buffer,
    "replicate-kontext",
    FLUX_KONTEXT,
    predictionId,
    Date.now() - started,
    0.04
  );
}
