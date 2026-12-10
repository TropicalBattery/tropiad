import { NextRequest } from "next/server";

import { apiError, apiSuccess } from "@/lib/api/response";
import { requireAppSession } from "@/lib/api/require-post-access";
import { createAdminClient } from "@/lib/supabase/admin";
import type { Promotion } from "@/lib/supabase/types";
import {
  createPromotionSchema,
  derivePromotionStatus,
} from "@/lib/validations/promotions";

export async function GET(request: NextRequest) {
  try {
    const access = await requireAppSession();
    if (!access.ok) {
      return access.response;
    }

    const companyId =
      request.nextUrl.searchParams.get("company_id") ?? access.companyId;

    if (companyId !== access.companyId) {
      return apiError("Company is not authorised.", 403);
    }

    const supabase = createAdminClient();
    const { data, error } = await supabase
      .from("promotions")
      .select("*")
      .eq("company_id", companyId)
      .order("start_date", { ascending: false });

    if (error) {
      return apiError(error.message, 500);
    }

    return apiSuccess((data ?? []) as Promotion[]);
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Failed to fetch promotions.";
    return apiError(message, 500);
  }
}

export async function POST(request: NextRequest) {
  try {
    const access = await requireAppSession();
    if (!access.ok) {
      return access.response;
    }

    const body: unknown = await request.json();
    const parsed = createPromotionSchema.safeParse(body);

    if (!parsed.success) {
      const message =
        parsed.error.issues.map((issue) => issue.message).join(". ") ||
        "Invalid promotion payload.";
      return apiError(message, 400);
    }

    if (parsed.data.company_id !== access.companyId) {
      return apiError("Company is not authorised.", 403);
    }

    const status = derivePromotionStatus(
      parsed.data.start_date,
      parsed.data.end_date
    );

    const normalizedSkus = (parsed.data.target_skus ?? [])
      .map((s) => s.trim().toUpperCase())
      .filter(Boolean);
    const scope =
      parsed.data.scope ?? (normalizedSkus.length > 0 ? "product" : "general");
    // Promotions ALWAYS start as 'draft' unless explicitly approved via dedicated approval action
    // (never auto-create or auto-activate without explicit business approval).
    const approvalStatus = "draft" as const;

    const basePayload = {
      company_id: access.companyId,
      title: parsed.data.title.trim(),
      description: parsed.data.description?.trim() || null,
      discount_type: parsed.data.discount_type ?? null,
      discount_value: parsed.data.discount_value?.trim() || null,
      promo_code: parsed.data.promo_code?.trim() || null,
      start_date: parsed.data.start_date,
      end_date: parsed.data.end_date,
      platforms: parsed.data.platforms ?? [],
      status,
    };

    const extendedPayload = {
      ...basePayload,
      scope,
      target_skus: normalizedSkus,
      approved_copy: parsed.data.approved_copy?.trim() || null,
      approved_selling_price: parsed.data.approved_selling_price ?? null,
      currency: parsed.data.currency?.trim() || "JMD",
      conditions: parsed.data.conditions?.trim() || null,
      approval_status: approvalStatus,
    };

    const supabase = createAdminClient();
    let { data, error } = await supabase
      .from("promotions")
      .insert(extendedPayload)
      .select("*")
      .single();

    if (
      error &&
      /scope|target_skus|approved_copy|approved_selling_price|approval_status|conditions|currency/i.test(
        error.message
      )
    ) {
      ({ data, error } = await supabase
        .from("promotions")
        .insert(basePayload)
        .select("*")
        .single());
    }

    if (error || !data) {
      return apiError(error?.message ?? "Failed to create promotion.", 500);
    }

    return apiSuccess(data as Promotion, 201);
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Failed to create promotion.";
    return apiError(message, 500);
  }
}
