/** Strip secrets from provider error strings before logging or UI display. */
export function sanitizeProviderMessage(raw: string): string {
  return raw
    .replace(/Bearer\s+\S+/gi, "Bearer [redacted]")
    .replace(/cfut_[A-Za-z0-9_-]+/g, "[redacted]")
    .replace(/r8_[A-Za-z0-9]+/g, "[redacted]")
    .replace(/CLOUDFLARE_API_TOKEN=\S+/gi, "CLOUDFLARE_API_TOKEN=[redacted]")
    .replace(/REPLICATE_API_KEY=\S+/gi, "REPLICATE_API_KEY=[redacted]")
    .replace(/Authorization["']?\s*[:=]\s*["']?[^"',}\s]+/gi, "Authorization:[redacted]")
    .slice(0, 800);
}

export function formatProviderErrorForLog(error: unknown): string {
  if (!error || typeof error !== "object") {
    return sanitizeProviderMessage(String(error));
  }
  const record = error as Record<string, unknown>;
  const payload: Record<string, unknown> = {
    name: record.name ?? undefined,
    message: typeof record.message === "string" ? sanitizeProviderMessage(record.message) : undefined,
  };
  if ("code" in record) payload.code = record.code;
  if ("httpStatus" in record) payload.httpStatus = record.httpStatus;
  if ("providerCode" in record) payload.providerCode = record.providerCode;
  if ("requestId" in record) payload.requestId = record.requestId;
  if ("provider" in record) payload.provider = record.provider;
  try {
    return JSON.stringify(payload);
  } catch {
    return sanitizeProviderMessage(String(error));
  }
}
