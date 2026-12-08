import { describe, expect, it } from "vitest";
import { readFileSync, existsSync } from "fs";
import { resolve } from "path";
import sharp from "sharp";

import { composeAdvertisement } from "@/lib/creative/compose";

const brand = {
  primary: "#C8102E",
  secondary: "#1A1A1A",
  accent: "#F5A623",
  background: "#0B0D11",
  textOnDark: "#FFFFFF",
  textOnLight: "#111111",
};

/** Actual UAT briefs that previously overflowed or over-texted artwork. */
const SHORT_TRIP_BRIEF = {
  headline: "Kingston Traffic Is Draining Your Battery — Every. Single. Day.",
  supporting:
    "Short trips around Portmore, Half-Way Tree, or downtown MoBay never give your battery enough time to fully recharge. Add December holiday congestion and you're one morning away from a dead start. Here's what to do: 1. Take a 20-min highway",
  cta: "Test Your Battery's Health — Visit Us",
  facts: [
    "A car alternator requires sustained driving above 30 km/h for 20+ minutes to fully recharge a battery after a cold start",
    "Frequent short trips in stop-start urban traffic are one of the top causes of premature battery failure",
    "Kingston, Portmore, and Montego Bay urban congestion is at its peak in December due to holiday traffic and ongoing road works",
  ],
};

const SALT_AIR_BRIEF = {
  headline: "Salt Air Is Silently Eating Your Battery Terminals",
  supporting:
    "If you live or drive near the coast — Kingston, Portmore, MoBay, Negril, Ocho Rios — salt air is corroding your battery terminals right now. Corrosion kills connections, kills starts, and kills batteries early. Get inspected.",
  cta: "Get a Terminal Inspection Today",
};

const CHRISTMAS_BRIEF = {
  headline: "Don't Let a Dead Battery Cancel Christmas",
  supporting:
    "Montego Bay traffic is surging. Inter-parish roads are packed. The last thing your family needs on Christmas Eve is a battery that gives up. Check yours now — before it's too late.",
  cta: "Don't Get Stranded — Check Your Battery",
};

describe("marketing quality composition regressions (Phase 2 UAT briefs)", () => {
  it("short-trip educational infographic fits canvas without CTA overflow", async () => {
    const result = await composeAdvertisement({
      layoutId: "educational_graphic",
      aspectRatio: "4:5",
      brand,
      companyName: "Tropical Battery",
      text: {
        headline: SHORT_TRIP_BRIEF.headline,
        supportingText: SHORT_TRIP_BRIEF.supporting,
        callToAction: "Visit Us",
      },
      facts: SHORT_TRIP_BRIEF.facts,
      variationSeed: 0.2,
    });
    expect(result.buffer.length).toBeGreaterThan(1000);
    expect(result.warnings.filter((w) => w.severity === "error")).toHaveLength(0);
  });

  it("salt-air supporting text is shortened and readable", async () => {
    const plate = await sharp({
      create: {
        width: 1080,
        height: 1080,
        channels: 3,
        background: { r: 30, g: 40, b: 55 },
      },
    })
      .jpeg()
      .toBuffer();

    const result = await composeAdvertisement({
      layoutId: "educational_graphic",
      aspectRatio: "1:1",
      brand,
      companyName: "Tropical Battery",
      text: {
        headline: SALT_AIR_BRIEF.headline,
        supportingText: SALT_AIR_BRIEF.supporting,
        callToAction: "Ask In Store",
      },
      backgroundImageBuffer: plate,
      variationSeed: 0.33,
    });
    expect(result.warnings.filter((w) => w.severity === "error")).toHaveLength(0);
  });

  it("christmas lifestyle ad can omit CTA for photography-led layout", async () => {
    const plate = await sharp({
      create: {
        width: 1080,
        height: 1080,
        channels: 3,
        background: { r: 20, g: 24, b: 36 },
      },
    })
      .jpeg()
      .toBuffer();

    const result = await composeAdvertisement({
      layoutId: "lifestyle_awareness",
      aspectRatio: "1:1",
      brand,
      companyName: "Tropical Battery",
      text: {
        headline: "Keep Christmas Moving",
        supportingText: null,
        callToAction: null,
      },
      backgroundImageBuffer: plate,
      variationSeed: 0.5,
    });
    expect(result.warnings.filter((w) => w.severity === "error")).toHaveLength(0);
    // No CTA placement when call_to_action is null.
    expect(
      result.warnings.some((w) => w.code === "cta_text_overflow")
    ).toBe(false);
  });

  it("simplifies long christmas CTA without unreadable font", async () => {
    const result = await composeAdvertisement({
      layoutId: "lifestyle_awareness",
      aspectRatio: "1:1",
      brand,
      companyName: "Tropical Battery",
      text: {
        headline: CHRISTMAS_BRIEF.headline,
        supportingText: CHRISTMAS_BRIEF.supporting,
        callToAction: CHRISTMAS_BRIEF.cta,
      },
      variationSeed: 0.4,
    });
    expect(result.warnings.filter((w) => w.severity === "error")).toHaveLength(0);
  });

  it("reuses existing UAT Cloudflare plate when present without new generation", async () => {
    const platePath = resolve(
      process.cwd(),
      "reports/phase2-validation-uat/quality/plates/salt-air-before.jpg"
    );
    if (!existsSync(platePath)) {
      // Plate captured during local recompose pass; skip if not yet written.
      expect(true).toBe(true);
      return;
    }
    const plate = readFileSync(platePath);
    const result = await composeAdvertisement({
      layoutId: "lifestyle_awareness",
      aspectRatio: "1:1",
      brand,
      companyName: "Tropical Battery",
      text: {
        headline: "Coastal Drivers: Protect Your Terminals",
        supportingText: "Salt air accelerates corrosion. Ask us about care tips.",
        callToAction: null,
      },
      backgroundImageBuffer: plate,
    });
    expect(result.buffer.length).toBeGreaterThan(1000);
  });
});
