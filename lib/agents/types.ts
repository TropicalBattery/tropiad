import type { BrandConfig } from "@/lib/supabase/types";

export type TrendBriefAngle = {
  angle: string;
  why_now: string;
  suggested_content_type: "image" | "video" | "carousel";
  source_urls: string[];
  confidence: "low" | "medium" | "high";
  risk_notes: string | null;
};

export type TrendBrief = {
  fallback_used: boolean;
  generated_at: string;
  industry: string;
  angles: TrendBriefAngle[];
  raw_text: string;
};

export type MediaProvider =
  | "flux"
  | "flux-schnell"
  | "flux-kontext"
  | "cloudflare-flux-schnell"
  | "veo"
  | "template-composition"
  | "protected-composition"
  | "template-fallback";

export type ProductionMode =
  | "template_based"
  | "protected_product"
  | "freeform_generation"
  | "premium_reference";

export type AgentCostContext = {
  companyId: string;
  runId?: string;
  postId?: string;
  standaloneBudget?: import("@/lib/overstock/generate-ad-now-budget").StandaloneBudgetController;
};

export type ProduceVisualParams = {
  postId: string;
  companyId: string;
  concept: string;
  contentType: "image" | "video" | "carousel";
  brandConfig: BrandConfig;
  context?: AgentCostContext;
  /**
   * Reuse existing visual_prompt / captions — do not call Claude.
   * Used for Live UAT image-only retry after provider failure.
   */
  imageOnly?: boolean;
};
