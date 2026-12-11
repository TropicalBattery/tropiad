import { describe, expect, it } from "vitest";
import sharp from "sharp";

import { composeAdvertisement } from "@/lib/creative/compose";
import { composeCarouselSlide } from "@/lib/creative/carousel/compose-slide";
import { buildCarouselDocumentFromBrief } from "@/lib/creative/carousel/document";
import {
  assertBundledFontsAvailable,
  measureFontTextWidth,
  svgTextPath,
  verifyGlyphCoverage,
} from "@/lib/creative/fonts";
import { templateBriefRequiresPhotographicBackground } from "@/lib/creative/produce-still";
import { validateRenderedArtwork } from "@/lib/creative/validate-output";
import {
  renderCarouselNavigationFooterSvg,
  selectVisualTopic,
} from "@/lib/creative/visual-elements";
import {
  alignPhotographicPromptWithConcept,
  briefFromConceptFallback,
  type CreativeBrief,
} from "@/lib/creative/brief";
import {
  isHeadlineRevisionRequired,
  planWorkspaceRecovery,
} from "@/lib/content/recovery";

const TB_BRAND = {
  primary: "#E32726",
  secondary: "#212222",
  accent: "#0047BA",
  background: "#1A0A0A",
  textOnDark: "#FFFFFF",
  textOnLight: "#111111",
};

const FLEET_AUDIT_STORED_BRIEF: CreativeBrief = {
  headline: "Fleet Audit Before January Hits",
  layout_id: "technical_highlight",
  aspect_ratio: "16:9",
  call_to_action: "Talk to Our Fleet Team",
  creative_style: "technical_highlight",
  production_mode: "template_based",
  supporting_text: "One check now saves downtime when business ramps up.",
  visual_direction:
    "Confident, corporate-leaning layout featuring a row of commercial vehicles (van, truck, minibus) with clean iconography; professional dark palette with green and yellow accents.",
  marketing_objective:
    "Generate B2B leads and reinforce Tropical Battery's commercial fleet credentials before the year closes.",
  brand_application_requirements:
    "Tropical Battery logo prominently placed; include a fleet enquiry prompt or contact CTA clearly visible.",
};

async function makeMockScenePlate(width: number, height: number): Promise<Buffer> {
  // Gradient + horizon scene so luminance is realistic without external calls.
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
    <defs>
      <linearGradient id="sky" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="#13293D"/>
        <stop offset="55%" stop-color="#2A4D69"/>
        <stop offset="100%" stop-color="#1B263B"/>
      </linearGradient>
    </defs>
    <rect width="100%" height="100%" fill="url(#sky)"/>
    <rect x="0" y="${Math.round(height * 0.62)}" width="${width}" height="${Math.round(height * 0.38)}" fill="#1E232B"/>
    <rect x="${Math.round(width * 0.58)}" y="${Math.round(height * 0.44)}" width="${Math.round(width * 0.32)}" height="${Math.round(height * 0.24)}" rx="12" fill="#323F4B"/>
  </svg>`;
  return sharp(Buffer.from(svg)).jpeg({ quality: 90 }).toBuffer();
}

describe("bundled Roboto typography (OS-font-independent SVG paths)", () => {
  it("loads all four bundled Roboto weights and renders pure <path> outlines with zero <text> tags", () => {
    const info = assertBundledFontsAvailable();
    expect(info.weightsLoaded).toEqual([400, 500, 700, 800]);

    const width = measureFontTextWidth("Fleet Audit Before January Hits", 72, 800);
    expect(width).toBeGreaterThan(700);
    expect(width).toBeLessThan(1300);

    const svg = svgTextPath({
      text: "Fleet Audit Before January Hits",
      x: 65,
      y: 200,
      fontSize: 72,
      fontWeight: 800,
      fill: "#FFFFFF",
      shadowStroke: "rgba(0,0,0,0.45)",
      shadowStrokeWidth: 4,
    });
    expect(svg).toContain("<path ");
    expect(svg).not.toContain("<text");
  });

  it("verifies glyph coverage and catches unsupported missing glyphs", () => {
    const ok = verifyGlyphCoverage(
      "Fleet Audit Before January Hits — Talk to Our Fleet Team!",
      800
    );
    expect(ok.ok).toBe(true);
    expect(ok.missingChars).toEqual([]);

    // Private-use code point guaranteed to map to .notdef (index 0)
    const missing = verifyGlyphCoverage("Test \uE000 glyph", 700);
    expect(missing.ok).toBe(false);
    expect(missing.missingChars).toContain("\uE000");
  });
});

describe("template-based visual completeness & routing guard", () => {
  it("flags the exact stored Fleet Audit brief as requiring a photographic background", () => {
    expect(
      templateBriefRequiresPhotographicBackground({
        brief: FLEET_AUDIT_STORED_BRIEF,
        layoutId: "technical_highlight",
        hasProduct: false,
      })
    ).toBe(true);
  });

  it("does NOT force photographic upgrade for a structured 3-tip educational infographic", () => {
    expect(
      templateBriefRequiresPhotographicBackground({
        brief: {
          headline: "Three checks before you drive",
          layout_id: "educational_graphic",
          creative_style: "educational",
          production_mode: "template_based",
          verified_product_facts: [
            "Check terminals for corrosion",
            "Confirm secure cable fit",
            "Test before highway trips",
          ],
        },
        layoutId: "educational_graphic",
        hasProduct: false,
      })
    ).toBe(false);
  });

  it("refuses to render Fleet Audit as an empty dark technical_highlight template without product, photo, or facts", async () => {
    await expect(
      composeAdvertisement({
        layoutId: "technical_highlight",
        aspectRatio: "16:9",
        brand: TB_BRAND,
        companyName: "Tropical Battery",
        text: {
          headline: FLEET_AUDIT_STORED_BRIEF.headline!,
          supportingText: FLEET_AUDIT_STORED_BRIEF.supporting_text,
          callToAction: FLEET_AUDIT_STORED_BRIEF.call_to_action,
        },
        product: null,
        facts: [],
        variationSeed: 0.472,
      })
    ).rejects.toThrow(/missing|requires a verified product photograph/i);
  });

  it("renders Fleet Audit cleanly as a full-bleed 16:9 photo overlay with zero layout/quality errors", async () => {
    const plate = await makeMockScenePlate(1920, 1080);
    const result = await composeAdvertisement({
      layoutId: "technical_highlight",
      aspectRatio: "16:9",
      brand: TB_BRAND,
      companyName: "Tropical Battery",
      text: {
        headline: FLEET_AUDIT_STORED_BRIEF.headline!,
        supportingText: FLEET_AUDIT_STORED_BRIEF.supporting_text,
        callToAction: FLEET_AUDIT_STORED_BRIEF.call_to_action,
      },
      product: null,
      backgroundImageBuffer: plate,
      variationSeed: 0.472,
    });
    expect(result.width).toBe(1920);
    expect(result.height).toBe(1080);
    expect(result.warnings.filter((w) => w.severity === "error")).toEqual([]);
  });

  it("renders 4:5 seasonal_campaign photo overlay cleanly without mid-frame split or errors", async () => {
    const plate = await makeMockScenePlate(1080, 1350);
    const result = await composeAdvertisement({
      layoutId: "seasonal_campaign",
      aspectRatio: "4:5",
      brand: TB_BRAND,
      companyName: "Tropical Battery",
      text: {
        headline: "Road Ready for Christmas",
        supportingText: "Power up before you roll out.",
        callToAction: "Check In With Us",
      },
      product: null,
      backgroundImageBuffer: plate,
      variationSeed: 0.48,
    });
    expect(result.width).toBe(1080);
    expect(result.height).toBe(1350);
    expect(result.warnings.filter((w) => w.severity === "error")).toEqual([]);
  });

  it("renders 4:5 carousel slides with bundled Roboto paths and zero quality errors", async () => {
    const result = await composeCarouselSlide({
      slide: {
        index: 0,
        role: "intro",
        headline: "Why SUVs Demand More Battery Power",
        supportingText: "Infotainment, charging ports, and electronics add up fast.",
        ctaText: null,
        instructions: null,
        useProductPhoto: false,
        useAiBackground: false,
      },
      brandName: "Tropical Battery",
      brand: TB_BRAND,
      aspectRatio: "4:5",
    });
    expect(result.width).toBe(1080);
    expect(result.height).toBe(1350);
    expect(result.warnings).toEqual([]);
  });
});

describe("post-render pixel quality validation", () => {
  it("rejects vanished headline text (simulating production Fleet Audit failure)", async () => {
    const width = 640;
    const height = 360;
    const blankDark = await sharp({
      create: { width, height, channels: 3, background: { r: 20, g: 22, b: 25 } },
    })
      .jpeg()
      .toBuffer();
    const emptyOverlay = await sharp({
      create: { width, height, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } },
    })
      .png()
      .toBuffer();

    const issues = await validateRenderedArtwork({
      finalBuffer: blankDark,
      textOverlayPng: emptyOverlay,
      expectedWidth: width,
      expectedHeight: height,
      layoutId: "technical_highlight",
      hasProduct: false,
      hasBackgroundImage: false,
      factsCount: 0,
      textRegions: [
        {
          name: "headline",
          box: { x: 300, y: 80, w: 280, h: 100 },
          fontSize: 48,
          lineCount: 2,
          lineHeight: 1.12,
          text: "Fleet Audit Before January Hits",
        },
      ],
    });

    expect(issues.some((i) => i.code === "rendered_text_missing" && i.severity === "error")).toBe(
      true
    );
    expect(
      issues.some((i) => i.code === "empty_canvas_composition" && i.severity === "error")
    ).toBe(true);
  });

  it("rejects collapsed microscopic tofu glyphs rendered far below expected font size", async () => {
    const width = 640;
    const height = 360;
    // Simulate tiny 8px-tall tofu boxes inside an area where a 60px headline was expected.
    const tofuSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
      ${Array.from({ length: 18 })
        .map(
          (_, i) =>
            `<rect x="${300 + i * 10}" y="120" width="7" height="9" fill="none" stroke="#FFFFFF" stroke-width="1"/>`
        )
        .join("")}
    </svg>`;
    const tofuOverlay = await sharp(Buffer.from(tofuSvg)).png().toBuffer();
    const darkBg = await sharp({
      create: { width, height, channels: 3, background: { r: 20, g: 22, b: 25 } },
    })
      .composite([{ input: tofuOverlay, left: 0, top: 0 }])
      .jpeg()
      .toBuffer();

    const issues = await validateRenderedArtwork({
      finalBuffer: darkBg,
      textOverlayPng: tofuOverlay,
      expectedWidth: width,
      expectedHeight: height,
      layoutId: "lifestyle_awareness",
      hasProduct: false,
      hasBackgroundImage: true,
      factsCount: 0,
      textRegions: [
        {
          name: "headline",
          box: { x: 300, y: 80, w: 280, h: 120 },
          fontSize: 60,
          lineCount: 2,
          lineHeight: 1.12,
          text: "Fleet Audit Before January Hits",
        },
      ],
    });

    expect(
      issues.some(
        (i) =>
          (i.code === "rendered_text_scale_invalid" || i.code === "rendered_text_missing") &&
          i.severity === "error"
      )
    ).toBe(true);
  });
});

describe("Creative brief concept-alignment & visual-first carousel refinement", () => {
  it("aligns fleet management photographic prompts to commercial fleet vehicles & depots rather than passenger sedans", () => {
    const fleetPrompt = alignPhotographicPromptWithConcept({
      prompt:
        "Warm morning sunlight on a clean Jamaican driveway with a parked car and tropical foliage.",
      concept:
        "Fleet Audit Before January Hits — B2B commercial fleet managers checking delivery vans and trucks to prevent downtime.",
      brief: {
        marketing_objective: "Drive commercial fleet battery audits",
        target_audience: "B2B fleet managers and logistics directors",
        headline: "Fleet Audit Before January Hits",
      },
    });
    expect(fleetPrompt).toMatch(/commercial fleet vehicles|delivery vans|box trucks/i);
    expect(fleetPrompt).toMatch(/avoiding unrelated private passenger sedans/i);

    // Consumer lifestyle commute concept stays consumer-focused
    const consumerPrompt = alignPhotographicPromptWithConcept({
      prompt: "Jamaican family SUV parked on a sunny suburban driveway.",
      concept: "Start strong every morning on the family school run.",
      brief: {
        creative_style: "lifestyle",
        headline: "Start Every Morning Strong",
      },
    });
    expect(consumerPrompt).not.toMatch(/commercial fleet|box trucks/i);
  });

  it("builds concise, topic-appropriate educational carousel slides with meaningful visuals and swipe cues", async () => {
    const doc = buildCarouselDocumentFromBrief({
      concept:
        "Why Jamaican heat wears down car batteries faster — 3 practical checks to keep your morning start strong.",
      brief: {
        headline: "3 Signs Jamaican Heat Is Wearing Your Battery",
        supporting_text:
          "Quick checks that prevent unexpected no-starts across island roads. Plus extra long explanation that belongs in the social caption rather than crammed onto every slide.",
        call_to_action: "Get a Free Check",
        creative_style: "educational",
        aspect_ratio: "4:5",
      },
      slideCount: 5,
    });

    expect(doc.slides).toHaveLength(5);
    // Body slides must not carry unrelated hardcoded Christmas gift copy or 280-char walls of text
    for (const slide of doc.slides) {
      expect(slide.headline).not.toMatch(/gift|DOT4 brake fluid/i);
      expect((slide.supportingText ?? "").length).toBeLessThanOrEqual(115);
    }

    expect(selectVisualTopic("Commercial fleet downtime check")).toBe("fleet_commercial");
    expect(selectVisualTopic("Tropical heat wears down your battery")).toBe("heat_climate");
    expect(selectVisualTopic("Short trips limit full alternator recharge")).toBe("short_trips");

    const swipeFooter = renderCarouselNavigationFooterSvg({
      width: 1080,
      height: 1350,
      slideIndex: 0,
      totalSlides: 5,
      primary: "#E32726",
      showSwipeCue: true,
    });
    expect(swipeFooter).not.toContain("<text");
    expect(swipeFooter).toContain("<path ");

    const finalFooter = renderCarouselNavigationFooterSvg({
      width: 1080,
      height: 1350,
      slideIndex: 4,
      totalSlides: 5,
      primary: "#E32726",
      showSwipeCue: false,
    });
    expect(finalFooter).not.toContain("<path ");

    // Compose cover, body A, body B, and CTA slides — all pass pixel validation
    for (const idx of [0, 1, 2, 4]) {
      const rendered = await composeCarouselSlide({
        slide: doc.slides[idx]!,
        totalSlides: doc.slideCount,
        brand: TB_BRAND,
        aspectRatio: "4:5",
      });
      expect(rendered.width).toBe(1080);
      expect(rendered.height).toBe(1350);
      expect(rendered.warnings).toEqual([]);
      expect(rendered.buffer.length).toBeGreaterThan(20_000);
    }
  }, 20_000);

  it("derives clean non-ellipsis fallback headlines and exhausts wrapping/layout before flagging headline revision", async () => {
    // Exact affected post 7b959156 concept (had creative_brief = null)
    const fallback = briefFromConceptFallback({
      concept:
        "A forward-looking New Year brand storytelling post celebrating Jamaican drivers heading into 2025 with their rides in top form. The visual features a clean, proud vehicle on an open road with a fresh-start sunrise feel.",
    });
    expect(fallback.headline).toBeTruthy();
    expect(fallback.headline!).not.toMatch(/…|\.\.\.$/);
    expect(fallback.headline!.length).toBeLessThanOrEqual(56);
    expect(fallback.headline!).toMatch(/New Year/i);

    // Long but legitimate approved headline fits cleanly after exhausting wrapping & expanded band
    const photoPlate = await sharp({
      create: {
        width: 1080,
        height: 1080,
        channels: 3,
        background: { r: 22, g: 32, b: 48 },
      },
    })
      .jpeg()
      .toBuffer();

    const longValid = await composeAdvertisement({
      layoutId: "lifestyle_awareness",
      aspectRatio: "1:1",
      brand: TB_BRAND,
      companyName: "Tropical Battery",
      text: {
        headline:
          "Start the New Year With Confidence on Every Jamaican Highway From Kingston to Montego Bay",
        supportingText: "Reliable power for every mile ahead.",
        callToAction: null,
      },
      backgroundImageBuffer: photoPlate,
    });
    expect(longValid.width).toBe(1080);
    expect(longValid.height).toBe(1080);

    // Impossibly long headline still fails validation cleanly rather than silently truncating
    const impossibleHeadline = Array.from(
      { length: 4 },
      () =>
        "This extraordinarily long approved marketing headline keeps going across dozens of words so no readable typography at twenty eight pixels or larger could ever fit cleanly inside the safe area without overflowing"
    ).join(" ");
    await expect(
      composeAdvertisement({
        layoutId: "lifestyle_awareness",
        aspectRatio: "1:1",
        brand: TB_BRAND,
        companyName: "Tropical Battery",
        text: {
          headline: impossibleHeadline,
          supportingText: null,
          callToAction: null,
        },
        backgroundImageBuffer: photoPlate,
      })
    ).rejects.toThrow(/Approved artwork headline cannot fit/i);

    // Carousel slide also wraps longer headlines cleanly AND fails closed if impossibly long
    const longCarouselOk = await composeCarouselSlide({
      slide: {
        index: 1,
        role: "body",
        headline: "Why Tropical Heat Accelerates Battery Plate Corrosion Across Island Roads",
        supportingText: "Quick monthly checks keep your morning start reliable.",
        useProductPhoto: false,
        useAiBackground: false,
      },
      totalSlides: 5,
      brand: TB_BRAND,
      aspectRatio: "4:5",
    });
    expect(longCarouselOk.width).toBe(1080);

    await expect(
      composeCarouselSlide({
        slide: {
          index: 1,
          role: "body",
          headline: impossibleHeadline,
          supportingText: "Short tip.",
          useProductPhoto: false,
          useAiBackground: false,
        },
        totalSlides: 5,
        brand: TB_BRAND,
        aspectRatio: "4:5",
      })
    ).rejects.toThrow(/Approved artwork headline cannot fit/i);

    // Actionable recovery plan routes headline validation failures to edit_headline instead of blind retry
    const failedHeadlinePost = {
      id: "7b959156-1b44-4492-923f-713592902940",
      company_id: "46b83ebf-dd3e-495a-a0ef-aed3d0155e0c",
      platform: "Instagram",
      content_type: "Image",
      gate1_status: "approved",
      gate2_status: "pending",
      pipeline_stage: "failed",
      error_code: "validation_failure",
      error_message:
        "Composition layout failed validation: Approved artwork headline cannot fit at a readable size — flag for revision instead of truncating with ellipses.",
      image_url: null,
      video_url: null,
      branded_video_url: null,
      video_operation_id: null,
      media_provider: null,
      published_at: null,
      archived_at: null,
      scheduled_at: null,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    } as Parameters<typeof planWorkspaceRecovery>[0];
    expect(isHeadlineRevisionRequired(failedHeadlinePost)).toBe(true);
    const plan = planWorkspaceRecovery(failedHeadlinePost);
    expect(plan.action).toBe("edit_headline");
    expect(plan.label).toBe("Edit headline & resume");
  }, 20_000);
});
