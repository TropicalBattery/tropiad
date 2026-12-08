import { createHmac, timingSafeEqual } from "crypto";

/**
 * Zernio webhook signature verification.
 * Docs: X-Zernio-Signature = lowercase hex HMAC-SHA256(rawBody, secret).
 * Legacy alias: X-Late-Signature.
 */
export function getZernioWebhookSecret(): string | null {
  const secret =
    process.env.ZERNIO_WEBHOOK_SECRET?.trim() ||
    process.env.ZERNIO_WEBHOOK_SIGNING_SECRET?.trim() ||
    "";
  return secret || null;
}

export function extractZernioSignature(request: Request): string | null {
  return (
    request.headers.get("x-zernio-signature")?.trim() ||
    request.headers.get("x-late-signature")?.trim() ||
    null
  );
}

export function verifyZernioWebhookSignature(params: {
  rawBody: string | Buffer;
  signatureHeader: string | null | undefined;
  secret: string;
}): boolean {
  const signature = params.signatureHeader?.trim();
  if (!signature || !params.secret) {
    return false;
  }

  const expected = createHmac("sha256", params.secret)
    .update(params.rawBody)
    .digest("hex");

  try {
    const sigBuf = Buffer.from(signature, "utf8");
    const expBuf = Buffer.from(expected, "utf8");
    if (sigBuf.length !== expBuf.length) {
      return false;
    }
    return timingSafeEqual(sigBuf, expBuf);
  } catch {
    return false;
  }
}
