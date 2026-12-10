"use client";

import { Loader2, X } from "lucide-react";
import { useMemo, useState } from "react";

import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import type { Promotion } from "@/lib/supabase/types";
import type {
  PromotionDiscountType,
  PromotionScope,
} from "@/lib/validations/promotions";

type PromotionFormProps = {
  open: boolean;
  companyId: string;
  activePlatforms: string[];
  onClose: () => void;
  onCreated: (promotion: Promotion) => void;
};

type FormState = {
  title: string;
  description: string;
  scope: PromotionScope;
  targetSkus: string;
  approvedCopy: string;
  approvedSellingPrice: string;
  conditions: string;
  discountType: PromotionDiscountType | "";
  discountValue: string;
  promoCode: string;
  startDate: string;
  endDate: string;
  platforms: string[];
};

const DISCOUNT_TYPE_OPTIONS: {
  value: PromotionDiscountType;
  label: string;
}[] = [
  { value: "percentage", label: "Percentage off" },
  { value: "fixed", label: "Fixed amount off" },
  { value: "bogo", label: "Buy one get one" },
  { value: "free_item", label: "Free item" },
  { value: "other", label: "Other" },
];

const EMPTY_FORM: FormState = {
  title: "",
  description: "",
  scope: "general",
  targetSkus: "",
  approvedCopy: "",
  approvedSellingPrice: "",
  conditions: "",
  discountType: "",
  discountValue: "",
  promoCode: "",
  startDate: "",
  endDate: "",
  platforms: [],
};

export function PromotionForm({
  open,
  companyId,
  activePlatforms,
  onClose,
  onCreated,
}: PromotionFormProps) {
  const [form, setForm] = useState<FormState>(EMPTY_FORM);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const platformOptions = useMemo(
    () => (activePlatforms.length > 0 ? activePlatforms : ["Instagram"]),
    [activePlatforms]
  );

  if (!open) {
    return null;
  }

  function togglePlatform(platform: string) {
    setForm((current) => ({
      ...current,
      platforms: current.platforms.includes(platform)
        ? current.platforms.filter((value) => value !== platform)
        : [...current.platforms, platform],
    }));
  }

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);

    if (!form.title.trim() || !form.startDate || !form.endDate) {
      setError("Title, start date, and end date are required.");
      return;
    }

    const parsedSkus = form.targetSkus
      .split(/[\s,]+/)
      .map((s) => s.trim().toUpperCase())
      .filter(Boolean);

    if (form.scope === "product" && parsedSkus.length === 0) {
      setError("Product-specific promotions require at least one SKU.");
      return;
    }

    const parsedPrice = form.approvedSellingPrice.trim()
      ? Number(form.approvedSellingPrice.trim())
      : null;
    if (parsedPrice !== null && (!Number.isFinite(parsedPrice) || parsedPrice < 0)) {
      setError("Approved selling price must be a non-negative number.");
      return;
    }

    setSubmitting(true);

    try {
      const response = await fetch("/api/promotions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          company_id: companyId,
          title: form.title.trim(),
          description: form.description.trim() || undefined,
          scope: form.scope,
          target_skus: form.scope === "product" ? parsedSkus : [],
          approved_copy: form.approvedCopy.trim() || undefined,
          approved_selling_price: parsedPrice,
          currency: "JMD",
          conditions: form.conditions.trim() || undefined,
          discount_type: form.discountType || undefined,
          discount_value: form.discountValue.trim() || undefined,
          promo_code: form.promoCode.trim() || undefined,
          start_date: form.startDate,
          end_date: form.endDate,
          platforms: form.platforms,
        }),
      });

      const payload = (await response.json()) as {
        data: Promotion | null;
        error: string | null;
      };

      if (!response.ok || !payload.data) {
        throw new Error(payload.error ?? "Failed to create promotion.");
      }

      onCreated(payload.data);
      setForm(EMPTY_FORM);
      onClose();
    } catch (submitError) {
      const message =
        submitError instanceof Error
          ? submitError.message
          : "Failed to create promotion.";
      setError(message);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <>
      <button
        type="button"
        className="fixed inset-0 z-40 bg-black/50"
        onClick={onClose}
        aria-label="Close promotion form"
      />

      <aside className="fixed inset-y-0 right-0 z-50 flex w-[420px] max-w-full flex-col border-l border-[#E5E7EB] dark:border-[#2a2a2a] bg-white dark:bg-[#161616] shadow-2xl">
        <div className="flex items-center justify-between border-b border-[#E5E7EB] dark:border-[#2a2a2a] px-6 py-4">
          <h2 className="text-lg font-semibold text-[#111111] dark:text-white">Add promotion</h2>
          <button
            type="button"
            onClick={onClose}
            className="rounded-md p-1 text-[#6b7280] dark:text-slate-400 hover:bg-[#FDF2F2] dark:hover:bg-[#f8fafc] dark:bg-[#1f1f1f] hover:text-[#111111] dark:text-white"
            aria-label="Close"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <form
          onSubmit={handleSubmit}
          className="flex flex-1 flex-col overflow-y-auto px-6 py-5"
        >
          <div className="space-y-5">
            <div className="space-y-2">
              <Label htmlFor="promotion-title">Title</Label>
              <Input
                id="promotion-title"
                value={form.title}
                onChange={(event) =>
                  setForm((current) => ({
                    ...current,
                    title: event.target.value,
                  }))
                }
                required
                className="border-[#E5E7EB] bg-[#f8fafc] dark:border-[#2a2a2a] dark:bg-[#0a0a0a] text-[#111111] dark:text-white"
              />
            </div>

            <div className="space-y-2">
              <Label>Promotion scope</Label>
              <Select
                value={form.scope}
                onValueChange={(value) =>
                  setForm((current) => ({
                    ...current,
                    scope: value as PromotionScope,
                  }))
                }
              >
                <SelectTrigger className="border-[#E5E7EB] bg-[#f8fafc] dark:border-[#2a2a2a] dark:bg-[#0a0a0a] text-[#111111] dark:text-white">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="general">General brand promotion</SelectItem>
                  <SelectItem value="product">Product-specific promotion (SKU-linked)</SelectItem>
                </SelectContent>
              </Select>
            </div>

            {form.scope === "product" ? (
              <div className="space-y-2">
                <Label htmlFor="promotion-skus">Associated SKUs</Label>
                <Input
                  id="promotion-skus"
                  value={form.targetSkus}
                  onChange={(event) =>
                    setForm((current) => ({
                      ...current,
                      targetSkus: event.target.value,
                    }))
                  }
                  placeholder="e.g. 96MP810L, 96M918L"
                  className="border-[#E5E7EB] bg-[#f8fafc] dark:border-[#2a2a2a] dark:bg-[#0a0a0a] text-[#111111] dark:text-white"
                />
                <p className="text-[11px] text-[#6b7280] dark:text-slate-400">
                  When an approved promotion matches an overstock SKU, tropiAd coordinates both into one advertisement.
                </p>
              </div>
            ) : null}

            <div className="space-y-2">
              <Label htmlFor="promotion-description">Description</Label>
              <Textarea
                id="promotion-description"
                value={form.description}
                onChange={(event) =>
                  setForm((current) => ({
                    ...current,
                    description: event.target.value,
                  }))
                }
                rows={2}
                className="border-[#E5E7EB] bg-[#f8fafc] dark:border-[#2a2a2a] dark:bg-[#0a0a0a] text-[#111111] dark:text-white"
              />
            </div>

            <div className="space-y-2">
              <Label htmlFor="promotion-approved-copy">Approved promotional copy</Label>
              <Textarea
                id="promotion-approved-copy"
                value={form.approvedCopy}
                onChange={(event) =>
                  setForm((current) => ({
                    ...current,
                    approvedCopy: event.target.value,
                  }))
                }
                placeholder="Verified customer-facing offer wording (AI will not invent claims beyond this)"
                rows={2}
                className="border-[#E5E7EB] bg-[#f8fafc] dark:border-[#2a2a2a] dark:bg-[#0a0a0a] text-[#111111] dark:text-white"
              />
            </div>

            <div className="grid grid-cols-2 gap-4">
              <div className="space-y-2">
                <Label htmlFor="promotion-price">Approved selling price (JMD)</Label>
                <Input
                  id="promotion-price"
                  type="number"
                  min="0"
                  step="0.01"
                  value={form.approvedSellingPrice}
                  onChange={(event) =>
                    setForm((current) => ({
                      ...current,
                      approvedSellingPrice: event.target.value,
                    }))
                  }
                  placeholder="Optional customer price"
                  className="border-[#E5E7EB] bg-[#f8fafc] dark:border-[#2a2a2a] dark:bg-[#0a0a0a] text-[#111111] dark:text-white"
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="promotion-conditions">Conditions</Label>
                <Input
                  id="promotion-conditions"
                  value={form.conditions}
                  onChange={(event) =>
                    setForm((current) => ({
                      ...current,
                      conditions: event.target.value,
                    }))
                  }
                  placeholder="e.g. While stocks last; trade-in required"
                  className="border-[#E5E7EB] bg-[#f8fafc] dark:border-[#2a2a2a] dark:bg-[#0a0a0a] text-[#111111] dark:text-white"
                />
              </div>
            </div>

            <p className="rounded-md border border-amber-200 bg-amber-50/70 px-3 py-2 text-xs text-amber-900 dark:border-amber-900/50 dark:bg-amber-950/30 dark:text-amber-200">
              New promotions are saved as <strong>Draft</strong> and require explicit operator approval before entering weekly campaigns.
            </p>

            <div className="space-y-2">
              <Label>Discount type</Label>
              <Select
                value={form.discountType}
                onValueChange={(value) =>
                  setForm((current) => ({
                    ...current,
                    discountType: value as PromotionDiscountType,
                  }))
                }
              >
                <SelectTrigger className="border-[#E5E7EB] bg-[#f8fafc] dark:border-[#2a2a2a] dark:bg-[#0a0a0a] text-[#111111] dark:text-white">
                  <SelectValue placeholder="Select discount type" />
                </SelectTrigger>
                <SelectContent>
                  {DISCOUNT_TYPE_OPTIONS.map((option) => (
                    <SelectItem key={option.value} value={option.value}>
                      {option.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-2">
              <Label htmlFor="promotion-discount-value">Discount value</Label>
              <Input
                id="promotion-discount-value"
                value={form.discountValue}
                onChange={(event) =>
                  setForm((current) => ({
                    ...current,
                    discountValue: event.target.value,
                  }))
                }
                placeholder="e.g. 20% or $500 JMD"
                className="border-[#E5E7EB] bg-[#f8fafc] dark:border-[#2a2a2a] dark:bg-[#0a0a0a] text-[#111111] dark:text-white"
              />
            </div>

            <div className="space-y-2">
              <Label htmlFor="promotion-code">Promo code</Label>
              <Input
                id="promotion-code"
                value={form.promoCode}
                onChange={(event) =>
                  setForm((current) => ({
                    ...current,
                    promoCode: event.target.value,
                  }))
                }
                className="border-[#E5E7EB] bg-[#f8fafc] dark:border-[#2a2a2a] dark:bg-[#0a0a0a] text-[#111111] dark:text-white"
              />
            </div>

            <div className="grid grid-cols-2 gap-4">
              <div className="space-y-2">
                <Label htmlFor="promotion-start-date">Start date</Label>
                <Input
                  id="promotion-start-date"
                  type="date"
                  value={form.startDate}
                  onChange={(event) =>
                    setForm((current) => ({
                      ...current,
                      startDate: event.target.value,
                    }))
                  }
                  required
                  className="border-[#E5E7EB] bg-[#f8fafc] dark:border-[#2a2a2a] dark:bg-[#0a0a0a] text-[#111111] dark:text-white"
                />
              </div>

              <div className="space-y-2">
                <Label htmlFor="promotion-end-date">End date</Label>
                <Input
                  id="promotion-end-date"
                  type="date"
                  value={form.endDate}
                  onChange={(event) =>
                    setForm((current) => ({
                      ...current,
                      endDate: event.target.value,
                    }))
                  }
                  required
                  className="border-[#E5E7EB] bg-[#f8fafc] dark:border-[#2a2a2a] dark:bg-[#0a0a0a] text-[#111111] dark:text-white"
                />
              </div>
            </div>

            <div className="space-y-3">
              <Label>Platforms</Label>
              <div className="space-y-2">
                {platformOptions.map((platform) => (
                  <label
                    key={platform}
                    className="flex items-center gap-3 text-sm text-[#374151] dark:text-slate-300"
                  >
                    <Checkbox
                      checked={form.platforms.includes(platform)}
                      onCheckedChange={() => togglePlatform(platform)}
                    />
                    <span>{platform}</span>
                  </label>
                ))}
              </div>
            </div>

            {error ? <p className="text-sm text-red-400">{error}</p> : null}
          </div>

          <div className="mt-auto flex justify-end gap-3 border-t border-[#E5E7EB] dark:border-[#2a2a2a] pt-5">
            <Button
              type="button"
              variant="outline"
              onClick={onClose}
              className="border-[#E5E7EB] dark:border-[#2a2a2a] bg-transparent text-[#374151] dark:text-slate-300 hover:bg-[#FDF2F2] dark:hover:bg-[#f8fafc] dark:bg-[#1f1f1f]"
            >
              Cancel
            </Button>
            <Button
              type="submit"
              disabled={submitting}
              className="bg-[#CC2B2B] text-white dark:bg-violet-600 hover:bg-violet-500"
            >
              {submitting ? (
                <>
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                  Saving...
                </>
              ) : (
                "Save promotion"
              )}
            </Button>
          </div>
        </form>
      </aside>
    </>
  );
}
