/**
 * Phase 3 carousel acceptance — local Sharp/SVG only.
 * No DB writes, no paid providers, no network generation.
 *
 * Demonstrates: 5-slide branded carousel, fail simulation, retry of one slide,
 * preservation of successful slide buffers.
 */
import fs from "fs";
import path from "path";

import { composeCarouselSlide } from "../lib/creative/carousel/compose-slide";
import {
  assertAllSlidesReady,
  buildDefaultCarouselDocument,
} from "../lib/creative/carousel/document";
import type { CarouselSlideBrief } from "../lib/creative/carousel/types";

const OUT = path.join(process.cwd(), "reports", "phase3-acceptance", "carousel");

type SlideArtifact = {
  index: number;
  role: string;
  status: "ready" | "failed" | "pending";
  path: string | null;
  error: string | null;
  buffer: Buffer | null;
};

async function renderSlide(slide: CarouselSlideBrief): Promise<Buffer> {
  const result = await composeCarouselSlide({
    slide,
    brandName: "Tropical Battery",
    brand: {
      primary: "#C8102E",
      secondary: "#111111",
      accent: "#F5C542",
      background: "#1A0A0A",
      textOnDark: "#FFFFFF",
      textOnLight: "#111111",
    },
  });
  return result.buffer;
}

async function main() {
  fs.mkdirSync(OUT, { recursive: true });

  const document = buildDefaultCarouselDocument({
    concept: "Power through Jamaican heat — acceptance carousel",
    slideCount: 5,
    headlineHints: [
      "Power through the heat",
      "Vibration-ready construction",
      "Salt-air protection tips",
      "Island-wide branch support",
      "Visit Tropical Battery today",
    ],
  });

  const artifacts: SlideArtifact[] = document.slides.map((slide) => ({
    index: slide.index,
    role: slide.role,
    status: "pending",
    path: null,
    error: null,
    buffer: null,
  }));

  // Pass 1: produce slides; force failure on slide index 3 (4th slide).
  for (const slide of document.slides) {
    if (slide.index === 3) {
      artifacts[slide.index] = {
        ...artifacts[slide.index],
        status: "failed",
        error: "Simulated generation failure for acceptance retry demo.",
        path: null,
        buffer: null,
      };
      console.log(`slide ${slide.index}: FAILED (simulated)`);
      continue;
    }

    const buffer = await renderSlide(slide);
    const file = path.join(OUT, `slide-${slide.index}-${slide.role}.jpg`);
    fs.writeFileSync(file, buffer);
    artifacts[slide.index] = {
      ...artifacts[slide.index],
      status: "ready",
      path: file,
      buffer,
      error: null,
    };
    console.log(`slide ${slide.index}: READY ${file} (${buffer.length} bytes)`);
  }

  const beforeRetry = assertAllSlidesReady(
    artifacts.map((a) => ({ slide_index: a.index, status: a.status })),
    document.slideCount
  );
  console.log("ready-check before retry:", beforeRetry);

  // Preserve successful buffers — prove they are unchanged after retry.
  const preservedHashes = artifacts
    .filter((a) => a.status === "ready" && a.buffer)
    .map((a) => ({
      index: a.index,
      bytes: a.buffer!.length,
      head: a.buffer!.subarray(0, 16).toString("hex"),
    }));

  // Retry failed slide only.
  const failed = document.slides.find((s) => s.index === 3)!;
  const retried = await renderSlide(failed);
  const retryPath = path.join(OUT, `slide-3-body-retried.jpg`);
  fs.writeFileSync(retryPath, retried);
  artifacts[3] = {
    index: 3,
    role: failed.role,
    status: "ready",
    path: retryPath,
    buffer: retried,
    error: null,
  };
  console.log(`slide 3: RETRIED ${retryPath} (${retried.length} bytes)`);

  for (const preserved of preservedHashes) {
    const current = artifacts[preserved.index];
    const head = current.buffer!.subarray(0, 16).toString("hex");
    if (current.buffer!.length !== preserved.bytes || head !== preserved.head) {
      throw new Error(
        `Successful slide ${preserved.index} was mutated during retry — unacceptable.`
      );
    }
  }
  console.log("preservation check: OK (successful slides unchanged)");

  const afterRetry = assertAllSlidesReady(
    artifacts.map((a) => ({ slide_index: a.index, status: a.status })),
    document.slideCount
  );
  if (!afterRetry.ok) {
    throw new Error(afterRetry.reason);
  }
  console.log("ready-check after retry:", afterRetry);

  // Contact strip: write manifest for review.
  const manifest = {
    slideCount: document.slideCount,
    aspectRatio: document.aspectRatio,
    ordering: artifacts.map((a) => ({
      index: a.index,
      role: a.role,
      status: a.status,
      file: a.path ? path.basename(a.path) : null,
    })),
    branding: {
      brandName: "Tropical Battery",
      primaryColor: "#C8102E",
      engine: "sharp+svg-programmatic",
    },
    paidGeneration: false,
  };
  fs.writeFileSync(
    path.join(OUT, "manifest.json"),
    JSON.stringify(manifest, null, 2)
  );
  console.log("wrote", path.join(OUT, "manifest.json"));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
