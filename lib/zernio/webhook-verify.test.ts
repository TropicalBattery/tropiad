import { describe, expect, it } from "vitest";
import { createHmac } from "crypto";

import { verifyZernioWebhookSignature } from "@/lib/zernio/webhook-verify";

describe("verifyZernioWebhookSignature", () => {
  it("accepts a valid HMAC-SHA256 hex signature", () => {
    const secret = "test-secret";
    const rawBody = '{"id":"evt-1","event":"webhook.test"}';
    const signature = createHmac("sha256", secret)
      .update(rawBody)
      .digest("hex");

    expect(
      verifyZernioWebhookSignature({
        rawBody,
        signatureHeader: signature,
        secret,
      })
    ).toBe(true);
  });

  it("rejects tampered bodies and missing signatures", () => {
    const secret = "test-secret";
    const signature = createHmac("sha256", secret)
      .update('{"ok":true}')
      .digest("hex");

    expect(
      verifyZernioWebhookSignature({
        rawBody: '{"ok":false}',
        signatureHeader: signature,
        secret,
      })
    ).toBe(false);

    expect(
      verifyZernioWebhookSignature({
        rawBody: "{}",
        signatureHeader: null,
        secret,
      })
    ).toBe(false);
  });
});
