export type ProductionErrorCode =
  | "provider_unavailable"
  | "authentication"
  | "billing"
  | "quota"
  | "invalid_request"
  | "generation_failure"
  | "timeout"
  | "branding_failure"
  | "storage_failure"
  | "validation_failure"
  | "ambiguous_submission"
  | "unknown";

export type ClassifiedProductionError = {
  code: ProductionErrorCode;
  userMessage: string;
  technicalDetail: string;
};

export function classifyProductionError(error: unknown): ClassifiedProductionError {
  const technicalDetail =
    error instanceof Error ? error.message : String(error ?? "Unknown error");
  const lower = technicalDetail.toLowerCase();

  if (
    lower.includes("not found") ||
    lower.includes("unavailable") ||
    lower.includes("retired")
  ) {
    return {
      code: "provider_unavailable",
      userMessage: "This production provider is currently unavailable.",
      technicalDetail,
    };
  }
  if (lower.includes("unauthorized") || lower.includes("api key") || lower.includes("401")) {
    return {
      code: "authentication",
      userMessage: "Provider authentication failed. Check configuration.",
      technicalDetail,
    };
  }
  if (lower.includes("billing") || lower.includes("payment") || lower.includes("402")) {
    return {
      code: "billing",
      userMessage: "Provider billing or credits are blocking generation.",
      technicalDetail,
    };
  }
  if (lower.includes("quota") || lower.includes("rate limit") || lower.includes("429")) {
    return {
      code: "quota",
      userMessage: "Provider quota was exceeded. Try again later.",
      technicalDetail,
    };
  }
  if (lower.includes("ambiguous") || lower.includes("unknown submission")) {
    return {
      code: "ambiguous_submission",
      userMessage:
        "Submission outcome is unclear. Do not retry until the previous job is cleared.",
      technicalDetail,
    };
  }
  if (lower.includes("timeout") || lower.includes("timed out") || lower.includes("deadline")) {
    return {
      code: "timeout",
      userMessage: "Production timed out before completion.",
      technicalDetail,
    };
  }
  if (lower.includes("creatomate") || lower.includes("branding")) {
    return {
      code: "branding_failure",
      userMessage: "Video branding failed after media was generated.",
      technicalDetail,
    };
  }
  if (lower.includes("storage") || lower.includes("upload") || lower.includes("bucket")) {
    return {
      code: "storage_failure",
      userMessage: "Media could not be stored. Retry storage when ready.",
      technicalDetail,
    };
  }
  if (lower.includes("layout") || lower.includes("validation") || lower.includes("overflow")) {
    return {
      code: "validation_failure",
      userMessage: "Generated media failed validation checks.",
      technicalDetail,
    };
  }
  if (lower.includes("invalid") || lower.includes("bad request") || lower.includes("400")) {
    return {
      code: "invalid_request",
      userMessage: "The generation request was rejected as invalid.",
      technicalDetail,
    };
  }
  if (lower.includes("failed") || lower.includes("generation")) {
    return {
      code: "generation_failure",
      userMessage: "Generation failed. You can retry this stage.",
      technicalDetail,
    };
  }
  return {
    code: "unknown",
    userMessage: "Something went wrong during production.",
    technicalDetail,
  };
}
