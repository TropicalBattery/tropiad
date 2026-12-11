export type StructuredJsonExtractResult<T> = {
  value: T;
  method:
    | "direct"
    | "fenced"
    | "balanced"
    | "trailing_comma_fix"
    | "quote_escape_fix"
    | "truncated_repair";
  truncated: boolean;
};

export class StructuredJsonError extends Error {
  readonly causeDetail?: string;
  readonly truncated: boolean;
  readonly rawPreview: string;

  constructor(
    message: string,
    options?: { causeDetail?: string; truncated?: boolean; raw?: string }
  ) {
    super(message);
    this.name = "StructuredJsonError";
    this.causeDetail = options?.causeDetail;
    this.truncated = Boolean(options?.truncated);
    this.rawPreview = (options?.raw ?? "").slice(0, 400);
  }
}

function stripBom(text: string): string {
  return text.replace(/^\uFEFF/, "").trim();
}

/**
 * Extract fenced JSON. Supports closed fences and truncated open fences
 * (common when max_tokens cuts mid-response after ```json).
 */
export function extractFenced(text: string): string | null {
  const closed = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (closed?.[1]?.trim()) {
    return closed[1].trim();
  }
  const open = text.match(/```(?:json)?\s*([\s\S]*)$/i);
  if (open?.[1]?.trim()) {
    return open[1].trim();
  }
  return null;
}

/** Find the first balanced JSON value starting at `[` or `{`. */
export function extractBalancedJson(text: string): string | null {
  const startCandidates = [
    text.indexOf("["),
    text.indexOf("{"),
  ].filter((i) => i >= 0);
  if (startCandidates.length === 0) return null;
  const start = Math.min(...startCandidates);
  const open = text[start];
  const close = open === "[" ? "]" : "}";
  let depth = 0;
  let inString = false;
  let escaped = false;

  for (let i = start; i < text.length; i += 1) {
    const ch = text[i];
    if (inString) {
      if (escaped) {
        escaped = false;
        continue;
      }
      if (ch === "\\") {
        escaped = true;
        continue;
      }
      if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
      continue;
    }
    if (ch === open) depth += 1;
    if (ch === close) {
      depth -= 1;
      if (depth === 0) {
        return text.slice(start, i + 1);
      }
    }
  }
  return null;
}

function looksTruncated(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return true;
  const last = trimmed[trimmed.length - 1];
  if (last === "," || last === ":" || last === '"' || last === "\\") return true;
  const opens = (trimmed.match(/[\[{]/g) ?? []).length;
  const closes = (trimmed.match(/[\]}]/g) ?? []).length;
  return opens > closes;
}

/** Structural-only repair: close open braces/brackets outside strings. Never invents values. */
export function repairTruncatedJson(text: string): string | null {
  const startCandidates = [
    text.indexOf("["),
    text.indexOf("{"),
  ].filter((i) => i >= 0);
  if (startCandidates.length === 0) return null;
  const start = Math.min(...startCandidates);
  let slice = text.slice(start).trim();

  // Drop a trailing incomplete string fragment after the last safe comma/brace.
  if ((slice.match(/"/g) ?? []).length % 2 === 1) {
    const lastQuote = slice.lastIndexOf('"');
    const lastComma = Math.max(slice.lastIndexOf(","), slice.lastIndexOf("{"), slice.lastIndexOf("["));
    if (lastQuote > lastComma) {
      slice = slice.slice(0, lastComma >= 0 ? lastComma : lastQuote).trim();
      if (slice.endsWith(",")) slice = slice.slice(0, -1);
    }
  }

  // Remove trailing commas before closing.
  slice = slice.replace(/,\s*$/g, "");

  const stack: string[] = [];
  let inString = false;
  let escaped = false;
  for (let i = 0; i < slice.length; i += 1) {
    const ch = slice[i];
    if (inString) {
      if (escaped) {
        escaped = false;
        continue;
      }
      if (ch === "\\") {
        escaped = true;
        continue;
      }
      if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
      continue;
    }
    if (ch === "{" || ch === "[") stack.push(ch);
    if (ch === "}" || ch === "]") stack.pop();
  }
  if (inString) return null;

  let repaired = slice.replace(/,\s*([}\]])/g, "$1");
  while (stack.length) {
    const open = stack.pop();
    repaired += open === "{" ? "}" : "]";
  }
  return repaired;
}

function tryParse(text: string): unknown {
  return JSON.parse(text);
}

/**
 * Extract and parse JSON object/array from model text.
 * Does not invent marketing fields — only structural recovery.
 */
export function parseStructuredJson<T = unknown>(
  rawText: string,
  options?: {
    expectArray?: boolean;
    expectObject?: boolean;
    /** When false (default), truncated structural repair is rejected. */
    allowTruncatedRepair?: boolean;
  }
): StructuredJsonExtractResult<T> {
  const text = stripBom(rawText);
  if (!text) {
    throw new StructuredJsonError("Model returned empty text; cannot parse JSON.", {
      truncated: true,
      raw: text,
    });
  }

  const attempts: Array<{ method: StructuredJsonExtractResult<T>["method"]; candidate: string; truncated: boolean }> = [];

  const fenced = extractFenced(text);
  if (fenced) {
    attempts.push({ method: "fenced", candidate: fenced, truncated: looksTruncated(fenced) });
  }
  attempts.push({ method: "direct", candidate: text, truncated: looksTruncated(text) });

  const balanced = extractBalancedJson(text);
  if (balanced) {
    attempts.push({
      method: "balanced",
      candidate: balanced,
      truncated: false,
    });
  }

  let lastError: unknown;
  for (const attempt of attempts) {
    try {
      const value = tryParse(attempt.candidate) as T;
      if (options?.expectArray && !Array.isArray(value)) {
        throw new Error("Expected a JSON array.");
      }
      if (options?.expectObject && (typeof value !== "object" || value == null || Array.isArray(value))) {
        throw new Error("Expected a JSON object.");
      }
      return { value, method: attempt.method, truncated: attempt.truncated };
    } catch (error) {
      lastError = error;
      const withCommaFix = attempt.candidate.replace(/,\s*([}\]])/g, "$1");
      if (withCommaFix !== attempt.candidate) {
        try {
          const value = tryParse(withCommaFix) as T;
          if (options?.expectArray && !Array.isArray(value)) {
            throw new Error("Expected a JSON array.");
          }
          return { value, method: "trailing_comma_fix", truncated: attempt.truncated };
        } catch (error2) {
          lastError = error2;
        }
      }

      // Narrow, non-destructive repair for a single unescaped closing double
      // quote immediately before a JSON string terminator (e.g. `...Battery."",`).
      // Only applied when the payload is NOT truncated so we never salvage
      // incomplete outputs.
      if (!attempt.truncated) {
        const withQuoteFix = attempt.candidate.replace(
          /([^\s:\[,{])""(\s*[,}\]])/g,
          '$1\\""$2'
        );
        if (withQuoteFix !== attempt.candidate) {
          try {
            const value = tryParse(withQuoteFix) as T;
            if (options?.expectArray && !Array.isArray(value)) {
              throw new Error("Expected a JSON array.");
            }
            if (
              options?.expectObject &&
              (typeof value !== "object" || value == null || Array.isArray(value))
            ) {
              throw new Error("Expected a JSON object.");
            }
            return { value, method: "quote_escape_fix", truncated: false };
          } catch (error3) {
            lastError = error3;
          }
        }
      }
    }
  }

  if (looksTruncated(text) || lastError) {
    const repaired = repairTruncatedJson(text);
    if (repaired) {
      try {
        const value = tryParse(repaired) as T;
        if (options?.expectArray && !Array.isArray(value)) {
          throw new Error("Expected a JSON array after truncation repair.");
        }
        if (options?.expectObject && (typeof value !== "object" || value == null || Array.isArray(value))) {
          throw new Error("Expected a JSON object after truncation repair.");
        }
        // Truncation repair may drop trailing incomplete items — refuse by default.
        if (!options?.allowTruncatedRepair) {
          throw new StructuredJsonError(
            "Model JSON appears truncated; refusing incomplete marketing data.",
            { truncated: true, raw: text, causeDetail: "truncated_repair_disabled" }
          );
        }
        return { value, method: "truncated_repair", truncated: true };
      } catch (error) {
        if (error instanceof StructuredJsonError) throw error;
        lastError = error;
      }
    }
  }

  const detail =
    lastError instanceof Error ? lastError.message : String(lastError ?? "unknown");
  throw new StructuredJsonError(
    `Failed to parse structured JSON from model output (${detail}).`,
    {
      causeDetail: detail,
      truncated: looksTruncated(text),
      raw: text,
    }
  );
}

export function getAnthropicTextBlocks(
  content: Array<{ type: string; text?: string }>
): string {
  return content
    .filter((block) => block.type === "text" && typeof block.text === "string")
    .map((block) => block.text as string)
    .join("\n")
    .trim();
}

export function getAnthropicToolInput(
  content: Array<{ type: string; name?: string; input?: unknown }>,
  toolName: string
): unknown | null {
  const block = content.find(
    (b) => b.type === "tool_use" && b.name === toolName
  );
  return block?.input ?? null;
}
