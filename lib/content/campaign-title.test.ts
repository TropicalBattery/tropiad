import { describe, expect, it } from "vitest";

import { deriveCampaignTitle } from "@/lib/content/campaign-title";

describe("deriveCampaignTitle", () => {
  it("returns a concise first sentence instead of a long brief", () => {
    const title = deriveCampaignTitle({
      concept:
        "Power you can trust on Jamaican roads. This concept explores heat, hills, and weekend trips with a long supporting brief that should not all appear in the card title.",
      caption: null,
      content_type: "Image",
    });
    expect(title).toBe("Power you can trust on Jamaican roads.");
  });

  it("strips agent metadata lines and UAT markers", () => {
    const title = deriveCampaignTitle({
      concept:
        "__PHASE23_LIVE_UAT__ Salt-air protection for coastal drivers\nFEATURE_PRODUCT: SKU-123\nCTA: Visit us",
      caption: null,
      content_type: "Image",
    });
    expect(title.toLowerCase()).toContain("salt-air");
    expect(title).not.toContain("__PHASE23");
    expect(title).not.toContain("FEATURE_PRODUCT");
  });
});
