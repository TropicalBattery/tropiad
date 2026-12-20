import { describe, expect, it } from "vitest";

import {
  brandVoiceDocAnalysisKind,
  buildBrandVoiceObjectPath,
  MAX_BRANDKIT_FILE_BYTES,
  parseBrandVoiceDocSummaryStatus,
  parseReferenceImages,
  REFERENCE_IMAGE_TYPES,
  validateBrandkitFile,
  VOICE_DOC_TYPES,
} from "./assets";

describe("validateBrandkitFile", () => {
  it("accepts pdf, docx, and txt voice documents", () => {
    for (const [name, type] of [
      ["voice.pdf", "application/pdf"],
      ["voice.docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"],
      ["voice.txt", "text/plain"],
    ]) {
      expect(validateBrandkitFile({ name, type, size: 100 }, VOICE_DOC_TYPES, "Doc")).toEqual({
        ok: true,
        contentType: type,
      });
    }
  });

  it("falls back to the extension when the browser reports no MIME type", () => {
    expect(validateBrandkitFile({ name: "voice.docx", type: "", size: 10 }, VOICE_DOC_TYPES, "Doc")).toEqual({
      ok: true,
      contentType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    });
  });

  it("rejects disallowed types, mismatched MIME, empty, and oversized files", () => {
    expect(validateBrandkitFile({ name: "voice.exe", type: "application/x-msdownload", size: 10 }, VOICE_DOC_TYPES, "Doc").ok).toBe(false);
    expect(validateBrandkitFile({ name: "ref.png", type: "text/html", size: 10 }, REFERENCE_IMAGE_TYPES, "Image").ok).toBe(false);
    expect(validateBrandkitFile({ name: "ref.png", type: "image/png", size: 0 }, REFERENCE_IMAGE_TYPES, "Image").ok).toBe(false);
    expect(
      validateBrandkitFile({ name: "ref.png", type: "image/png", size: MAX_BRANDKIT_FILE_BYTES + 1 }, REFERENCE_IMAGE_TYPES, "Image").ok
    ).toBe(false);
  });
});

describe("buildBrandVoiceObjectPath", () => {
  it("places files under <slug>/brand-voice/ with a unique sanitized name", () => {
    const path = buildBrandVoiceObjectPath("tropical-battery", "Brand Voice (v2).PDF");
    expect(path).toMatch(/^tropical-battery\/brand-voice\/[0-9a-f-]{36}-brand-voice-v2-\.pdf$/);
    expect(buildBrandVoiceObjectPath("tropical-battery", "a.png")).not.toBe(
      buildBrandVoiceObjectPath("tropical-battery", "a.png")
    );
  });
});

describe("parseReferenceImages", () => {
  it("keeps only well-formed {path, filename} entries", () => {
    expect(
      parseReferenceImages([
        { path: "tropical-battery/brand-voice/a.png", filename: "a.png" },
        { path: 1, filename: "bad" },
        "nope",
        null,
      ])
    ).toEqual([{ path: "tropical-battery/brand-voice/a.png", filename: "a.png" }]);
    expect(parseReferenceImages(null)).toEqual([]);
    expect(parseReferenceImages({ path: "x", filename: "y" })).toEqual([]);
  });
});

describe("brandVoiceDocAnalysisKind", () => {
  it("analyses only PDF and TXT", () => {
    expect(brandVoiceDocAnalysisKind("Voice.PDF")).toBe("pdf");
    expect(brandVoiceDocAnalysisKind("voice.txt")).toBe("txt");
    expect(brandVoiceDocAnalysisKind("voice.docx")).toBeNull();
    expect(brandVoiceDocAnalysisKind("voice")).toBeNull();
  });
});

describe("parseBrandVoiceDocSummaryStatus", () => {
  it("accepts only known statuses", () => {
    expect(parseBrandVoiceDocSummaryStatus("pending")).toBe("pending");
    expect(parseBrandVoiceDocSummaryStatus("ready")).toBe("ready");
    expect(parseBrandVoiceDocSummaryStatus("failed")).toBe("failed");
    expect(parseBrandVoiceDocSummaryStatus("done")).toBeNull();
    expect(parseBrandVoiceDocSummaryStatus(null)).toBeNull();
    expect(parseBrandVoiceDocSummaryStatus(undefined)).toBeNull();
  });
});
