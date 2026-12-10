"use client";

import { AlertTriangle, CheckCircle2, Loader2, Megaphone, Plus, Tag } from "lucide-react";
import Link from "next/link";
import { useMemo, useState } from "react";
import { toast } from "sonner";

import { PlatformBadge } from "@/components/dashboard/PlatformBadge";
import { PromotionForm } from "@/components/dashboard/PromotionForm";
import { Button } from "@/components/ui/button";
import { coordinatePromotionsWithOverstock } from "@/lib/promotions/coordination";
import type { Promotion } from "@/lib/supabase/types";
import { cn } from "@/lib/utils";
import {
  formatPromotionDate,
  getTodayIso,
  isPromotionActive,
  isPromotionScheduled,
} from "@/lib/validations/promotions";

type ClientPromotionsViewProps = {
  companyId: string;
  companySlug?: string;
  initialPromotions: Promotion[];
  activePlatforms: string[];
  queuedOverstockSkus?: string[];
};

function normalizePromotions(value: Promotion[] | null | undefined): Promotion[] {
  return Array.isArray(value) ? value : [];
}

export function ClientPromotionsView({
  companyId,
  companySlug,
  initialPromotions,
  activePlatforms,
  queuedOverstockSkus = [],
}: ClientPromotionsViewProps) {
  const [promotions, setPromotions] = useState(() =>
    normalizePromotions(initialPromotions)
  );
  const [formOpen, setFormOpen] = useState(false);
  const [updatingId, setUpdatingId] = useState<string | null>(null);

  const today = getTodayIso();

  const coordination = useMemo(
    () =>
      coordinatePromotionsWithOverstock({
        promotions,
        overstockSkus: queuedOverstockSkus,
        referenceDateIso: today,
        allowLegacyActive: true,
      }),
    [promotions, queuedOverstockSkus, today]
  );

  const { activeUpcoming, past } = useMemo(() => {
    const activeUpcomingItems: Promotion[] = [];
    const pastItems: Promotion[] = [];

    for (const promotion of promotions) {
      const isPast =
        promotion.status === "expired" || promotion.end_date < today;

      if (isPast) {
        pastItems.push(promotion);
      } else if (promotion.end_date >= today) {
        activeUpcomingItems.push(promotion);
      }
    }

    return { activeUpcoming: activeUpcomingItems, past: pastItems };
  }, [promotions, today]);

  function handlePromotionCreated(promotion: Promotion) {
    setPromotions((current) =>
      [promotion, ...normalizePromotions(current)].sort((left, right) =>
        right.start_date.localeCompare(left.start_date)
      )
    );
    toast.success("Promotion saved as Draft. Approve when ready to activate.");
  }

  async function handlePatchPromotion(
    promotionId: string,
    patch: Record<string, unknown>,
    successMsg: string
  ) {
    setUpdatingId(promotionId);
    try {
      const response = await fetch(`/api/promotions/${promotionId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(patch),
      });

      const payload = (await response.json()) as {
        data: Promotion | null;
        error: string | null;
      };

      if (!response.ok || !payload.data) {
        throw new Error(payload.error ?? "Failed to update promotion.");
      }

      setPromotions((current) =>
        normalizePromotions(current).map((promotion) =>
          promotion.id === promotionId ? payload.data! : promotion
        )
      );
      toast.success(successMsg);
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : "Failed to update promotion."
      );
    } finally {
      setUpdatingId(null);
    }
  }

  const hasPromotions = promotions.length > 0;

  return (
    <div className="-mx-4 min-h-full bg-[#F3F4F6] dark:bg-[#0a0a0a] px-4 py-2 lg:-mx-8 lg:px-8">
      <div className="space-y-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h2 className="text-2xl font-semibold text-[#111111] dark:text-white">
              Promotions
            </h2>
            <p className="mt-1 text-sm text-[#6b7280] dark:text-slate-400">
              Manage general brand and SKU-specific promotions. Approved product
              promotions automatically coordinate with queued overstock SKUs.
            </p>
          </div>
          <div className="flex items-center gap-2">
            {companySlug ? (
              <Link href={`/dashboard/${companySlug}/overstock`}>
                <Button type="button" variant="outline" size="sm">
                  View Overstock Queue
                </Button>
              </Link>
            ) : null}
            <Button
              type="button"
              onClick={() => setFormOpen(true)}
              className="shrink-0 bg-[#CC2B2B] text-white hover:bg-[#b02323]"
            >
              <Plus className="mr-2 h-4 w-4" />
              New Promotion
            </Button>
          </div>
        </div>

        {/* Coordination & conflict review banner */}
        {coordination.conflicts.length > 0 ? (
          <div className="rounded-xl border border-amber-300 bg-amber-50 p-4 dark:border-amber-800/60 dark:bg-amber-950/30">
            <div className="flex items-start gap-3">
              <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-amber-600 dark:text-amber-400" />
              <div className="space-y-1.5">
                <h3 className="text-sm font-semibold text-amber-900 dark:text-amber-200">
                  Promotional Conflict Review ({coordination.conflicts.length})
                </h3>
                <ul className="space-y-1 text-xs text-amber-900/90 dark:text-amber-200/90">
                  {coordination.conflicts.map((conflict, idx) => (
                    <li key={`${conflict.kind}-${idx}`}>
                      <strong>{conflict.sku ? `SKU ${conflict.sku}: ` : ""}</strong>
                      {conflict.message}
                    </li>
                  ))}
                </ul>
              </div>
            </div>
          </div>
        ) : null}

        {Object.keys(coordination.coordinatedBySku).length > 0 ? (
          <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 p-4 dark:border-emerald-900/50 dark:bg-emerald-950/20">
            <div className="flex items-start gap-3">
              <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-emerald-600 dark:text-emerald-400" />
              <div className="space-y-1">
                <h3 className="text-sm font-semibold text-emerald-900 dark:text-emerald-200">
                  Coordinated Overstock + Promotion Offers (
                  {Object.keys(coordination.coordinatedBySku).length})
                </h3>
                <p className="text-xs text-emerald-900/80 dark:text-emerald-200/80">
                  Each matched SKU below will produce one coordinated product
                  advertisement instead of duplicate overstock and promo posts:
                </p>
                <ul className="mt-1 space-y-1 text-xs text-emerald-900 dark:text-emerald-200">
                  {Object.values(coordination.coordinatedBySku).map((c) => (
                    <li key={c.sku}>
                      <span className="font-mono font-semibold">{c.sku}</span>:{" "}
                      {c.summary}
                    </li>
                  ))}
                </ul>
              </div>
            </div>
          </div>
        ) : null}

        {!hasPromotions ? (
          <div className="rounded-xl border border-[#E5E7EB] dark:border-[#2a2a2a] bg-white dark:bg-[#161616] px-6 py-16 text-center">
            <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-full bg-red-500/10">
              <Megaphone className="h-6 w-6 text-[#CC2B2B]" />
            </div>
            <p className="mx-auto max-w-md text-sm text-[#6b7280] dark:text-slate-400">
              No promotions yet. Add a general brand or SKU-specific promotion
              with approved pricing, copy, and conditions — tropiAd will never
              invent discounts or activate offers without approval.
            </p>
            <Button
              type="button"
              onClick={() => setFormOpen(true)}
              className="mt-6 bg-[#CC2B2B] text-white hover:bg-[#b02323]"
            >
              <Plus className="mr-2 h-4 w-4" />
              New Promotion
            </Button>
          </div>
        ) : (
          <>
            <section>
              <h3 className="mb-4 text-sm font-semibold uppercase tracking-widest text-[#6b7280] dark:text-slate-400">
                Active &amp; Upcoming
              </h3>

              {activeUpcoming.length > 0 ? (
                <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                  {activeUpcoming.map((promotion) => {
                    const active = isPromotionActive(promotion, today);
                    const upcoming = isPromotionScheduled(promotion, today);
                    const approvalStatus = promotion.approval_status ?? "approved";
                    const targetSkus = promotion.target_skus ?? [];
                    const scope =
                      promotion.scope ??
                      (targetSkus.length > 0 ? "product" : "general");

                    return (
                      <article
                        key={promotion.id}
                        className={cn(
                          "rounded-xl border border-[#E5E7EB] dark:border-[#2a2a2a] bg-white dark:bg-[#161616] p-5",
                          active
                            ? "border-l-4 border-l-emerald-500"
                            : upcoming
                              ? "border-l-4 border-l-sky-500"
                              : ""
                        )}
                      >
                        <div className="mb-3 flex flex-wrap items-center gap-2">
                          <span
                            className={cn(
                              "rounded-full px-2.5 py-0.5 text-[10px] font-semibold uppercase tracking-wider",
                              active
                                ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-400"
                                : "bg-sky-500/15 text-sky-700 dark:text-sky-400"
                            )}
                          >
                            {active ? "Active" : "Upcoming"}
                          </span>
                          <span
                            className={cn(
                              "rounded-full px-2.5 py-0.5 text-[10px] font-semibold uppercase tracking-wider",
                              approvalStatus === "approved"
                                ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300"
                                : "bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300"
                            )}
                          >
                            {approvalStatus}
                          </span>
                          <span className="inline-flex items-center gap-1 rounded-full bg-slate-100 px-2.5 py-0.5 text-[10px] font-medium uppercase tracking-wider text-slate-700 dark:bg-slate-800 dark:text-slate-300">
                            <Tag className="h-2.5 w-2.5" />
                            {scope === "product" ? "Product SKU" : "General brand"}
                          </span>
                        </div>

                        <h4 className="text-base font-semibold text-[#111111] dark:text-white">
                          {promotion.title}
                        </h4>

                        {targetSkus.length > 0 ? (
                          <div className="mt-2 flex flex-wrap gap-1.5">
                            {targetSkus.map((sku) => (
                              <span
                                key={sku}
                                className="rounded bg-slate-100 px-2 py-0.5 font-mono text-[11px] font-medium text-slate-800 dark:bg-[#222] dark:text-slate-200"
                              >
                                {sku}
                              </span>
                            ))}
                          </div>
                        ) : null}

                        {promotion.approved_copy ? (
                          <p className="mt-2 rounded-md border border-[#E5E7EB] bg-[#f8fafc] px-3 py-2 text-xs text-[#374151] dark:border-[#2a2a2a] dark:bg-[#0f0f0f] dark:text-slate-300">
                            <span className="font-semibold">Approved copy:</span>{" "}
                            {promotion.approved_copy}
                          </p>
                        ) : promotion.description ? (
                          <p className="mt-2 text-sm text-[#6b7280] dark:text-slate-400">
                            {promotion.description}
                          </p>
                        ) : null}

                        <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-[#374151] dark:text-slate-300">
                          {promotion.approved_selling_price != null ? (
                            <span>
                              Approved price:{" "}
                              <strong>
                                {promotion.currency ?? "JMD"}{" "}
                                {Number(
                                  promotion.approved_selling_price
                                ).toLocaleString()}
                              </strong>
                            </span>
                          ) : null}
                          {promotion.discount_value ? (
                            <span>
                              Offer: <strong>{promotion.discount_value}</strong>
                            </span>
                          ) : null}
                          {promotion.promo_code ? (
                            <span className="font-mono">
                              Code: <strong>{promotion.promo_code}</strong>
                            </span>
                          ) : null}
                        </div>

                        {promotion.conditions ? (
                          <p className="mt-1.5 text-xs text-[#6b7280] dark:text-slate-400">
                            Conditions: {promotion.conditions}
                          </p>
                        ) : null}

                        <p className="mt-3 text-xs text-[#9ca3af] dark:text-slate-500">
                          {formatPromotionDate(promotion.start_date)} &mdash;{" "}
                          {formatPromotionDate(promotion.end_date)}
                        </p>

                        {promotion.platforms.length > 0 ? (
                          <div className="mt-3 flex flex-wrap gap-2">
                            {promotion.platforms.map((platform) => (
                              <PlatformBadge key={platform} platform={platform} />
                            ))}
                          </div>
                        ) : null}

                        <div className="mt-4 flex flex-wrap gap-2">
                          {approvalStatus !== "approved" ? (
                            <Button
                              type="button"
                              size="sm"
                              disabled={updatingId === promotion.id}
                              onClick={() =>
                                void handlePatchPromotion(
                                  promotion.id,
                                  { approval_status: "approved" },
                                  "Promotion approved for campaign coordination."
                                )
                              }
                              className="bg-emerald-600 text-white hover:bg-emerald-700"
                            >
                              {updatingId === promotion.id ? (
                                <Loader2 className="mr-2 h-3.5 w-3.5 animate-spin" />
                              ) : (
                                <CheckCircle2 className="mr-1.5 h-3.5 w-3.5" />
                              )}
                              Approve promotion
                            </Button>
                          ) : null}
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            disabled={updatingId === promotion.id}
                            onClick={() =>
                              void handlePatchPromotion(
                                promotion.id,
                                { status: "expired", approval_status: "expired" },
                                "Promotion marked as expired."
                              )
                            }
                            className="border-[#E5E7EB] dark:border-[#2a2a2a] bg-transparent text-[#6b7280] dark:text-slate-400 hover:border-amber-500/40 hover:bg-amber-500/10 hover:text-amber-600"
                          >
                            {updatingId === promotion.id ? (
                              <>
                                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                                Updating...
                              </>
                            ) : (
                              "Mark as expired"
                            )}
                          </Button>
                        </div>
                      </article>
                    );
                  })}
                </div>
              ) : (
                <div className="rounded-xl border border-[#E5E7EB] dark:border-[#2a2a2a] bg-white dark:bg-[#161616] p-6 text-sm text-[#6b7280] dark:text-slate-400">
                  No active or upcoming promotions.
                </div>
              )}
            </section>

            <section>
              <h3 className="mb-4 text-sm font-semibold uppercase tracking-widest text-[#6b7280] dark:text-slate-400">
                Past Promotions
              </h3>

              {past.length > 0 ? (
                <div className="space-y-2">
                  {past.map((promotion) => (
                    <div
                      key={promotion.id}
                      className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-[#E5E7EB] dark:border-[#2a2a2a] bg-white dark:bg-[#161616]/60 px-4 py-3"
                    >
                      <div className="min-w-0">
                        <p className="text-sm font-medium text-[#9ca3af] dark:text-slate-500">
                          {promotion.title}
                        </p>
                        <p className="mt-0.5 text-xs text-slate-600">
                          {formatPromotionDate(promotion.start_date)} &mdash;{" "}
                          {formatPromotionDate(promotion.end_date)}
                        </p>
                      </div>
                      <span className="rounded-full bg-slate-500/10 px-2.5 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-[#9ca3af] dark:text-slate-500">
                        {promotion.status}
                      </span>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="rounded-xl border border-[#E5E7EB] dark:border-[#2a2a2a] bg-white dark:bg-[#161616]/60 p-6 text-sm text-slate-600">
                  No past promotions.
                </div>
              )}
            </section>
          </>
        )}
      </div>

      <PromotionForm
        open={formOpen}
        companyId={companyId}
        activePlatforms={activePlatforms}
        onClose={() => setFormOpen(false)}
        onCreated={handlePromotionCreated}
      />
    </div>
  );
}
