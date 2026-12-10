import fs from "fs";
import path from "path";

import { composeCarouselSlide } from "../lib/creative/carousel/compose-slide";

async function main() {
  const out = path.join(process.cwd(), "reports", "phase3-uat");
  fs.mkdirSync(out, { recursive: true });

  const slides = [
    {
      index: 0,
      role: "intro" as const,
      headline: "Power through the heat",
      supportingText: "Built for Jamaican roads.",
      ctaText: null,
    },
    {
      index: 1,
      role: "body" as const,
      headline: "Deep-cycle ready",
      supportingText: "Reliable starts every morning.",
      ctaText: null,
    },
    {
      index: 2,
      role: "cta" as const,
      headline: "Visit Tropical Battery",
      supportingText: "Island-wide locations.",
      ctaText: "Find a branch",
    },
  ];

  for (const slide of slides) {
    const result = await composeCarouselSlide({
      slide: {
        ...slide,
        instructions: null,
        useProductPhoto: false,
        useAiBackground: false,
      },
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
    const file = path.join(out, `carousel-slide-${slide.index}.jpg`);
    fs.writeFileSync(file, result.buffer);
    console.log("wrote", file, result.buffer.length);
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
