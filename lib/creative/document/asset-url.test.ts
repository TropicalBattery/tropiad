import { describe, expect, it } from "vitest";

import {
  creativeAssetRefAllowed,
  isConfiguredSupabaseStorageUrl,
} from "@/lib/creative/document/asset-url";

process.env.NEXT_PUBLIC_SUPABASE_URL ??=
  "https://qunnxsxeevoeflqfrzwz.supabase.co";

const COMPANY_ID = "46b83ebf-dd3e-495a-a0ef-aed3d0155e0c";
const OWNED =
  "https://qunnxsxeevoeflqfrzwz.supabase.co/storage/v1/object/public/brand-assets/tropical-battery/logo.png";

describe("Creative Center asset URL rules", () => {
  it("allows configured storage, owned assets, and the local brand logo", () => {
    expect(isConfiguredSupabaseStorageUrl(OWNED)).toBe(true);
    expect(
      creativeAssetRefAllowed({
        companyId: COMPANY_ID,
        companySlug: "tropical-battery",
        ref: OWNED,
        ownedUrls: new Set([OWNED]),
      })
    ).toBe(true);
    expect(
      creativeAssetRefAllowed({
        companyId: COMPANY_ID,
        companySlug: "tropical-battery",
        ref: "/tbc-logo.png",
        ownedUrls: new Set(),
      })
    ).toBe(true);
  });

  it("rejects foreign hosts even when the company slug appears in the path", () => {
    expect(
      creativeAssetRefAllowed({
        companyId: COMPANY_ID,
        companySlug: "tropical-battery",
        ref: "https://evil.example/tropical-battery/logo.png",
        ownedUrls: new Set(),
      })
    ).toBe(false);
    expect(
      creativeAssetRefAllowed({
        companyId: COMPANY_ID,
        companySlug: "tropical-battery",
        ref: "/etc/passwd",
        ownedUrls: new Set(),
      })
    ).toBe(false);
  });
});
