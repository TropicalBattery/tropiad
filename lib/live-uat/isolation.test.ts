import { describe, expect, it } from "vitest";

import {
  isLiveUatConcept,
  stripInternalUatMarkers,
} from "@/lib/live-uat/isolation";

describe("stripInternalUatMarkers", () => {
  it("removes validation markers from customer-facing text", () => {
    expect(
      stripInternalUatMarkers(
        "__PHASE24_VAL_UAT__ Festive Christmas gift guide"
      )
    ).toBe("Festive Christmas gift guide");
  });

  it("keeps detection on the raw concept", () => {
    const raw = "__PHASE24_VAL_UAT__ Festive Christmas gift guide";
    expect(isLiveUatConcept(raw)).toBe(true);
    expect(isLiveUatConcept(stripInternalUatMarkers(raw))).toBe(false);
  });
});
