import { describe, expect, it } from "vitest";

import {
  evaluatePostPhotoReadiness,
  extractTargetSkuFromPost,
  postRequiresAuthenticProductPhoto,
  stripTechnicalResolveWarnings,
  summarizePhotoLibraryStats,
  type MinimalPhotoRecord,
} from "@/lib/products/photo-readiness";
import type { Post } from "@/lib/supabase/types";

function makePost(overrides: Partial<Post> & Record<string, unknown> = {}): Post {
  return {
    id: "post-1",
    company_id: "company-1",
    run_id: "run-1",
    platform: "instagram",
    content_type: "Image",
    content_category: "promotional",
    concept: "Keep your engine cool this holiday season.",
    caption: null,
    hashtags: [],
    visual_prompt: null,
    image_url: null,
    video_url: null,
    branded_video_url: null,
    carousel_slides: null,
    featured_product_id: null,
    voice_over_script: null,
    suggested_time_tag: "morning",
    gate1_status: "pending",
    gate2_status: "pending",
    pipeline_stage: "ideation",
    edit_feedback: null,
    error_message: null,
    scheduled_at: null,
    published_at: null,
    archived_at: null,
    created_at: "2026-12-09T12:00:00Z",
    updated_at: "2026-12-09T12:00:00Z",
    ...overrides,
  } as Post;
}

function makePhoto(
  overrides: Partial<MinimalPhotoRecord> = {}
): MinimalPhotoRecord {
  return {
    id: "photo-1",
    name: "Tropical Battery 96MPL800L",
    sku: "96MPL800L",
    suggested_sku: null,
    match_status: "confirmed",
    active: true,
    role: "primary",
    photo_url: "https://example.com/photo.jpg",
    optimized_url: null,
    thumbnail_url: null,
    ...overrides,
  };
}

describe("stripTechnicalResolveWarnings", () => {
  it("strips legacy [PRODUCT_RESOLVE_WARNING: ...] markers from customer-facing text", () => {
    const raw =
      "Power your ride with reliable performance.\n\n[PRODUCT_RESOLVE_WARNING: No confirmed active photo for SKU 96MPL800L]";
    expect(stripTechnicalResolveWarnings(raw)).toBe(
      "Power your ride with reliable performance."
    );
  });

  it("handles null, undefined, and clean text safely", () => {
    expect(stripTechnicalResolveWarnings(null)).toBe("");
    expect(stripTechnicalResolveWarnings(undefined)).toBe("");
    expect(stripTechnicalResolveWarnings("Clean copy")).toBe("Clean copy");
  });
});

describe("extractTargetSkuFromPost & postRequiresAuthenticProductPhoto", () => {
  it("detects SKU from overstock_sku, creative_brief, or FEATURE_PRODUCT marker", () => {
    expect(
      extractTargetSkuFromPost(makePost({ overstock_sku: "aw-075" }))
    ).toBe("AW-075");
    expect(
      extractTargetSkuFromPost(
        makePost({ creative_brief: { featured_product_sku: "96mp805l" } })
      )
    ).toBe("96MP805L");
    expect(
      extractTargetSkuFromPost(
        makePost({ concept: "Great battery.\nFEATURE_PRODUCT: SKU FRZ-100" })
      )
    ).toBe("FRZ-100");
  });

  it("requires authentic product photo for overstock or protected_product concepts but not brand/lifestyle posts", () => {
    expect(
      postRequiresAuthenticProductPhoto(makePost({ overstock_sku: "AW-075" }))
    ).toBe(true);
    expect(
      postRequiresAuthenticProductPhoto(
        makePost({ production_mode: "protected_product" })
      )
    ).toBe(true);
    expect(
      postRequiresAuthenticProductPhoto(
        makePost({ content_category: "educational", production_mode: "editorial_art" })
      )
    ).toBe(false);
  });
});

describe("evaluatePostPhotoReadiness", () => {
  const companySlug = "tropical-battery";

  it("returns photo_required and blocks production when SKU has no matching photograph", () => {
    const post = makePost({ overstock_sku: "FRZ-TBF-24X300ML-D3" });
    const readiness = evaluatePostPhotoReadiness({
      post,
      photos: [],
      companySlug,
    });
    expect(readiness.status).toBe("photo_required");
    expect(readiness.label).toBe("Product photograph required");
    expect(readiness.blocksProduction).toBe(true);
    expect(readiness.canLinkNow).toBe(false);
    expect(readiness.actionHref).toBe(
      "/dashboard/tropical-battery/overstock?tab=photos"
    );
  });

  it("returns awaiting_confirmation when only a suggested/ambiguous photo exists", () => {
    const post = makePost({ overstock_sku: "AW-075" });
    const readiness = evaluatePostPhotoReadiness({
      post,
      photos: [
        makePhoto({
          id: "p-sug",
          sku: null,
          suggested_sku: "AW-075",
          match_status: "suggested",
          active: false,
        }),
      ],
      companySlug,
    });
    expect(readiness.status).toBe("awaiting_confirmation");
    expect(readiness.label).toBe("Product photograph awaiting confirmation");
    expect(readiness.blocksProduction).toBe(true);
  });

  it("returns inactive when a confirmed photo exists for the SKU but active=false", () => {
    const post = makePost({ overstock_sku: "96MP805L" });
    const readiness = evaluatePostPhotoReadiness({
      post,
      photos: [makePhoto({ sku: "96MP805L", match_status: "confirmed", active: false })],
      companySlug,
    });
    expect(readiness.status).toBe("inactive");
    expect(readiness.label).toBe("Product photograph inactive");
    expect(readiness.blocksProduction).toBe(true);
  });

  it("returns product_unavailable when offer_validation_status is held or inventory is unavailable", () => {
    const post = makePost({
      overstock_sku: "AW-075",
      offer_validation_status: "held",
      offer_validation_reason: "Zero local stock available.",
    });
    const readiness = evaluatePostPhotoReadiness({
      post,
      photos: [makePhoto({ sku: "AW-075", match_status: "confirmed", active: true })],
      companySlug,
    });
    expect(readiness.status).toBe("product_unavailable");
    expect(readiness.label).toBe("Product unavailable");
    expect(readiness.blocksProduction).toBe(true);
  });

  it("returns linkable (canLinkNow=true) when an existing concept can link a newly confirmed active photo without regenerating", () => {
    const post = makePost({
      overstock_sku: "96MPL800L",
      featured_product_id: null,
    });
    const photo = makePhoto({
      id: "photo-confirmed-active",
      sku: "96MPL800L",
      match_status: "confirmed",
      active: true,
    });
    const readiness = evaluatePostPhotoReadiness({
      post,
      photos: [photo],
      companySlug,
    });
    expect(readiness.status).toBe("linkable");
    expect(readiness.canLinkNow).toBe(true);
    expect(readiness.blocksProduction).toBe(true);
    expect(readiness.candidatePhotoId).toBe("photo-confirmed-active");
  });

  it("returns ready and unblocks production once linked to a confirmed active photograph", () => {
    const photo = makePhoto({
      id: "photo-ready",
      sku: "96MPL800L",
      match_status: "confirmed",
      active: true,
    });
    const post = makePost({
      overstock_sku: "96MPL800L",
      featured_product_id: "photo-ready",
    });
    const readiness = evaluatePostPhotoReadiness({
      post,
      photos: [photo],
      companySlug,
    });
    expect(readiness.status).toBe("ready");
    expect(readiness.blocksProduction).toBe(false);
  });

  it("blocks production when a previously linked photograph on a regular concept is later deactivated", () => {
    const deactivatedPhoto = makePhoto({
      id: "photo-deactivated",
      sku: "96MP805L",
      match_status: "confirmed",
      active: false,
    });
    // Regular (non-overstock) concept that only has featured_product_id set
    const post = makePost({
      overstock_sku: null,
      production_mode: null,
      featured_product_id: "photo-deactivated",
    });
    expect(postRequiresAuthenticProductPhoto(post)).toBe(true);
    const readiness = evaluatePostPhotoReadiness({
      post,
      photos: [deactivatedPhoto],
      companySlug,
    });
    expect(readiness.status).toBe("inactive");
    expect(readiness.label).toBe("Product photograph inactive");
    expect(readiness.blocksProduction).toBe(true);
  });

  it("blocks production when a previously linked photograph is deleted from product_photos", () => {
    const post = makePost({
      featured_product_id: "photo-deleted",
    });
    const readiness = evaluatePostPhotoReadiness({
      post,
      photos: [],
      companySlug,
    });
    expect(readiness.status).toBe("photo_required");
    expect(readiness.blocksProduction).toBe(true);
  });
});

describe("summarizePhotoLibraryStats", () => {
  it("accurately distinguishes confirmed-active, confirmed-inactive, awaiting-confirmation, and unmatched counts", () => {
    const photos: MinimalPhotoRecord[] = [
      ...Array.from({ length: 4 }, (_, i) =>
        makePhoto({
          id: `conf-inactive-${i}`,
          sku: `SKU-${i}`,
          match_status: "confirmed",
          active: false,
        })
      ),
      ...Array.from({ length: 32 }, (_, i) =>
        makePhoto({
          id: `sug-${i}`,
          sku: null,
          suggested_sku: `SUG-${i}`,
          match_status: "suggested",
          active: false,
        })
      ),
      ...Array.from({ length: 26 }, (_, i) =>
        makePhoto({
          id: `amb-${i}`,
          sku: null,
          suggested_sku: `AMB-${i}`,
          match_status: "ambiguous",
          active: false,
        })
      ),
      ...Array.from({ length: 33 }, (_, i) =>
        makePhoto({
          id: `unm-${i}`,
          sku: null,
          suggested_sku: null,
          match_status: "unmatched",
          active: false,
        })
      ),
    ];

    const stats = summarizePhotoLibraryStats(photos);
    expect(stats.totalPhotos).toBe(95);
    expect(stats.activeConfirmedPhotoCount).toBe(0);
    expect(stats.confirmedInactivePhotoCount).toBe(4);
    expect(stats.awaitingConfirmationPhotoCount).toBe(58);
    expect(stats.unmatchedPhotoCount).toBe(33);
    expect(stats.unconfirmedPhotoCount).toBe(91);
  });
});
