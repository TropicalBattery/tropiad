"use client";

import { useEffect, useState } from "react";

const FONTS = [
  { file: "Roboto-Regular.ttf", weight: "400" },
  { file: "Roboto-Medium.ttf", weight: "500" },
  { file: "Roboto-Bold.ttf", weight: "700" },
  { file: "Roboto-Black.ttf", weight: "800" },
] as const;

export function useCreativeFonts(): boolean {
  const [ready, setReady] = useState(false);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      if (typeof FontFace === "undefined") {
        setReady(true);
        return;
      }
      await Promise.all(
        FONTS.map(async (font) => {
          const face = new FontFace(
            "Roboto",
            `url(/api/creative/fonts/${font.file})`,
            { weight: font.weight }
          );
          const loaded = await face.load();
          document.fonts.add(loaded);
        })
      );
      if (!cancelled) setReady(true);
    }
    void load().catch(() => {
      if (!cancelled) setReady(true);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  return ready;
}
