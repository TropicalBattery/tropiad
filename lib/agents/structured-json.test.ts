import { describe, expect, it } from "vitest";

import {
  extractBalancedJson,
  getAnthropicTextBlocks,
  getAnthropicToolInput,
  parseStructuredJson,
  repairTruncatedJson,
  StructuredJsonError,
} from "@/lib/agents/structured-json";

describe("structured-json", () => {
  it("parses valid JSON object", () => {
    const result = parseStructuredJson<{ ok: boolean }>('{"ok":true}', {
      expectObject: true,
    });
    expect(result.value.ok).toBe(true);
    expect(result.truncated).toBe(false);
  });

  it("parses fenced JSON array", () => {
    const raw = "Here you go:\n```json\n[{\"a\":1},{\"a\":2}]\n```\n";
    const result = parseStructuredJson<Array<{ a: number }>>(raw, {
      expectArray: true,
    });
    expect(result.value).toEqual([{ a: 1 }, { a: 2 }]);
    expect(result.method).toBe("fenced");
  });

  it("recovers from an unclosed markdown fence (truncated max_tokens shape)", () => {
    const raw = "```json\n[{\"platform\":\"Instagram\",\"concept\":\"Trip ready\",\"content_type\":\"Image\",\"content_category\":\"educational\",\"suggested_time_tag\":\"morning\"}]";
    const result = parseStructuredJson<unknown[]>(raw, { expectArray: true });
    expect(Array.isArray(result.value)).toBe(true);
    expect(result.value).toHaveLength(1);
  });

  it("rejects malformed JSON that is not recoverable", () => {
    expect(() =>
      parseStructuredJson("{platform: Instagram, concept: nope}", {
        expectObject: true,
      })
    ).toThrow(StructuredJsonError);
  });

  it("rejects schema mismatch when an array was required", () => {
    expect(() =>
      parseStructuredJson('{"concepts":[]}', { expectArray: true })
    ).toThrow(/Expected a JSON array/i);
  });

  it("handles embedded quotation marks inside strings", () => {
    const raw = JSON.stringify({
      concept: 'Call it the "weekend warrior" pack',
      headline: 'Power that says "ready"',
    });
    const result = parseStructuredJson<{ concept: string; headline: string }>(
      `Prefix noise ${raw} trailing`
    );
    expect(result.value.concept).toContain('"weekend warrior"');
    expect(result.value.headline).toContain('"ready"');
  });

  it("rejects clearly truncated responses without inventing fields", () => {
    const truncated = `{"concepts":[{"platform":"Instagram","concept":"Ready for`;
    expect(() =>
      parseStructuredJson(truncated, { expectObject: true })
    ).toThrow(StructuredJsonError);
  });

  it("optionally marks truncated_repair when explicitly allowed", () => {
    const partial =
      '{"concepts":[{"platform":"Instagram","concept":"One","content_type":"Image","content_category":"promotional","suggested_time_tag":"morning","creative_brief":{"headline":"A"}},';
    expect(repairTruncatedJson(partial)).toBeTruthy();
    expect(() =>
      parseStructuredJson(partial, { expectObject: true })
    ).toThrow(/truncated|incomplete/i);
    const result = parseStructuredJson<{ concepts: unknown[] }>(partial, {
      expectObject: true,
      allowTruncatedRepair: true,
    });
    expect(result.truncated).toBe(true);
    expect(result.method).toBe("truncated_repair");
    expect(Array.isArray(result.value.concepts)).toBe(true);
  });

  it("extracts balanced JSON amid prose and web-search style noise", () => {
    const raw = [
      "I searched the web for recent battery news.",
      "Search result: Tropical Battery launches new SKU.",
      'Final answer: {"angles":[{"angle":"Storm readiness","why_now":"Season start","suggested_content_type":"image","source_urls":["https://example.com"],"confidence":"high","risk_notes":null}]}',
      "Let me know if you need more.",
    ].join("\n");
    const balanced = extractBalancedJson(raw);
    expect(balanced).toContain('"Storm readiness"');
    const result = parseStructuredJson<{ angles: unknown[] }>(raw, {
      expectObject: true,
    });
    expect(result.value.angles).toHaveLength(1);
  });

  it("fixes trailing commas", () => {
    const raw = '{"a":1,"b":[1,2,],}';
    const result = parseStructuredJson<{ a: number; b: number[] }>(raw, {
      expectObject: true,
    });
    expect(result.value).toEqual({ a: 1, b: [1, 2] });
    expect(result.method).toBe("trailing_comma_fix");
  });

  it("reads anthropic text and tool blocks", () => {
    const content = [
      { type: "text", text: "hello" },
      {
        type: "tool_use",
        name: "submit_live_uat_concepts",
        input: { concepts: [1, 2, 3, 4, 5] },
      },
    ];
    expect(getAnthropicTextBlocks(content)).toBe("hello");
    expect(
      getAnthropicToolInput(content, "submit_live_uat_concepts")
    ).toEqual({ concepts: [1, 2, 3, 4, 5] });
  });

  it("throws StructuredJsonError on empty input", () => {
    expect(() => parseStructuredJson("")).toThrow(StructuredJsonError);
  });
});
