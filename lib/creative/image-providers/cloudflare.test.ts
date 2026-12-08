import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import sharp from "sharp";

import {
  CLOUDFLARE_FLUX_SCHNELL_MODEL,
  estimateCloudflareFluxNeurons,
  estimateCloudflarePayableUsd,
  generateCloudflareFluxSchnell,
} from "@/lib/creative/image-providers/cloudflare";
import { ImageProviderError } from "@/lib/creative/image-providers/types";
import {
  getFallbackImageProvider,
  getPrimaryImageProvider,
} from "@/lib/creative/image-providers/index";

let tinyJpegBase64Value = "";

beforeAll(async () => {
  const buf = await sharp({
    create: { width: 8, height: 8, channels: 3, background: "#334155" },
  })
    .jpeg()
    .toBuffer();
  tinyJpegBase64Value = buf.toString("base64");
});

describe("cloudflare image provider helpers", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("estimates neurons and free-only payable cost", () => {
    const neurons = estimateCloudflareFluxNeurons({ steps: 4, tiles: 1 });
    expect(neurons).toBeCloseTo(4.8 + 9.6 * 4, 5);
    expect(estimateCloudflarePayableUsd({ neurons, freeOnly: true })).toEqual({
      estimatedCostUsd: 0,
      costIsEstimated: true,
    });
  });

  it("selects cloudflare as primary by default", () => {
    expect(getPrimaryImageProvider()).toBe("cloudflare");
    expect(getFallbackImageProvider()).toBe("replicate");
  });

  it("decodes mocked Cloudflare Base64 success without network to Replicate", async () => {
    process.env.CLOUDFLARE_ACCOUNT_ID = "test-account";
    process.env.CLOUDFLARE_API_TOKEN = "cfut_test_token";
    process.env.CREATIVE_CLOUDFLARE_STEPS = "4";

    const fetchMock = vi.fn(async () => {
      return new Response(
        JSON.stringify({
          success: true,
          result: { image: tinyJpegBase64Value },
        }),
        { status: 200, headers: { "cf-ray": "ray-test-1" } }
      );
    });
    vi.stubGlobal("fetch", fetchMock);

    const result = await generateCloudflareFluxSchnell({
      prompt: "empty studio backdrop, no products",
      companyId: "00000000-0000-4000-8000-000000000001",
      postId: "00000000-0000-4000-8000-000000000002",
    });

    expect(result.provider).toBe("cloudflare");
    expect(result.model).toBe(CLOUDFLARE_FLUX_SCHNELL_MODEL);
    expect(result.requestId).toBe("ray-test-1");
    expect(result.imageBuffer.length).toBeGreaterThan(20);
    expect(result.estimatedCostUsd).toBe(0);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const firstCall = fetchMock.mock.calls[0] as unknown as [string, RequestInit?];
    const url = String(firstCall[0]);
    expect(url).toContain("/ai/run/@cf/black-forest-labs/flux-1-schnell");
    expect(url).not.toContain("replicate.com");
  });

  it("classifies quota exhaustion errors", async () => {
    process.env.CLOUDFLARE_ACCOUNT_ID = "test-account";
    process.env.CLOUDFLARE_API_TOKEN = "cfut_test_token";
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        new Response(JSON.stringify({ success: false, errors: [{ message: "daily neuron quota exceeded" }] }), {
          status: 429,
        })
      )
    );

    await expect(
      generateCloudflareFluxSchnell({
        prompt: "test",
        companyId: "00000000-0000-4000-8000-000000000001",
        postId: "00000000-0000-4000-8000-000000000002",
      })
    ).rejects.toMatchObject({
      name: "ImageProviderError",
      code: "quota",
    } satisfies Partial<ImageProviderError>);
  });

  it("does not auto-fallback when Replicate paid fallback is disabled", async () => {
    process.env.CREATIVE_CLOUDFLARE_ENABLED = "true";
    process.env.CREATIVE_REPLICATE_FALLBACK_ENABLED = "false";
    process.env.CREATIVE_REPLICATE_PAID_FALLBACK_AUTHORIZED = "false";
    process.env.CLOUDFLARE_ACCOUNT_ID = "test-account";
    process.env.CLOUDFLARE_API_TOKEN = "cfut_test_token";

    vi.resetModules();
    vi.doMock("@/lib/agents/cost-tracking", () => ({
      logCostEvent: vi.fn(async () => undefined),
    }));

    const { generateFreeformAiImage } = await import(
      "@/lib/creative/image-providers/index"
    );

    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        new Response(
          JSON.stringify({
            success: false,
            errors: [{ message: "billing required" }],
          }),
          { status: 402 }
        )
      )
    );

    await expect(
      generateFreeformAiImage({
        prompt: "test",
        companyId: "00000000-0000-4000-8000-000000000001",
        postId: "00000000-0000-4000-8000-000000000002",
        liveUat: false,
      })
    ).rejects.toMatchObject({
      name: "ImageProviderError",
      code: "billing",
      provider: "cloudflare",
    });
  });
});
