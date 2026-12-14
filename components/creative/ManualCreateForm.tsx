"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { ImageIcon, LayoutTemplate, Type } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { ASPECT_RATIOS, LAYOUT_IDS } from "@/lib/creative/types";

const sectionClass =
  "rounded-[12px] border-[0.5px] border-[#E5E7EB] bg-white p-4 dark:border-[#2a2a2a] dark:bg-[#161616]";
const fieldLabelClass =
  "block text-[13px] text-[#6B7280] dark:text-slate-400";
const selectClass =
  "mt-1 h-10 w-full rounded-lg border border-border-subtle bg-bg-surface px-2 text-sm text-[#111111] dark:text-white";

type Photo = {
  id: string;
  name: string;
  sku: string | null;
};

export function ManualCreateForm({
  companySlug,
  initialLayout,
  initialTemplateId,
}: {
  companySlug: string;
  initialLayout?: string;
  initialTemplateId?: string;
}) {
  const router = useRouter();
  const [photos, setPhotos] = useState<Photo[]>([]);
  const [backgrounds, setBackgrounds] = useState<Array<{ url: string; label: string }>>([]);
  const [programmatic, setProgrammatic] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [templates, setTemplates] = useState<Array<{ id: string; name: string; active: boolean }>>([]);
  const [templateId, setTemplateId] = useState(initialTemplateId ?? "");
  const [form, setForm] = useState({
    layoutId:
      initialLayout && LAYOUT_IDS.includes(initialLayout as (typeof LAYOUT_IDS)[number])
        ? initialLayout
        : "product_spotlight",
    aspectRatio: "1:1",
    productPhotoId: "",
    backgroundStyle: "clean_light_studio",
    backgroundPlateUrl: "",
    headline: "",
    supportingText: "",
    callToAction: "",
    facts: "",
  });

  useEffect(() => {
    void fetch("/api/creative/templates")
      .then((response) => response.json())
      .then((payload: { data?: { templates: Array<{ id: string; name: string; active: boolean }> } }) => {
        setTemplates((payload.data?.templates ?? []).filter((template) => template.active));
      })
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    void fetch("/api/creative/assets")
      .then((response) => response.json())
      .then((payload: { data?: { photos: Photo[]; backgrounds: Array<{ url: string; label: string }>; programmaticBackgrounds: string[] } }) => {
        setPhotos(payload.data?.photos ?? []);
        setBackgrounds(payload.data?.backgrounds ?? []);
        setProgrammatic(payload.data?.programmaticBackgrounds ?? []);
        if (payload.data?.photos[0]) {
          setForm((current) => ({ ...current, productPhotoId: payload.data!.photos[0]!.id }));
        }
      });
  }, []);

  async function submit() {
    setBusy(true);
    try {
      if (!form.productPhotoId) {
        toast.error("A confirmed product photograph is required.");
        setBusy(false);
        return;
      }
      if (!form.facts.trim()) {
        toast.error("Verified product information is required.");
        setBusy(false);
        return;
      }
      const response = await fetch("/api/creative/documents", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          templateId: templateId || undefined,
          layoutId: form.layoutId,
          aspectRatio: form.aspectRatio,
          productPhotoId: form.productPhotoId || null,
          backgroundStyle: form.backgroundPlateUrl ? null : form.backgroundStyle,
          backgroundPlateUrl: form.backgroundPlateUrl || null,
          headline: form.headline,
          supportingText: form.supportingText,
          callToAction: form.callToAction,
          verifiedProductFacts: form.facts
            .split("\n")
            .map((line) => line.trim())
            .filter(Boolean),
        }),
      });
      const payload = (await response.json()) as {
        data?: { document: { id: string } };
        error?: string;
      };
      if (!response.ok || payload.error || !payload.data) {
        toast.error(payload.error ?? "Could not create artwork.");
        return;
      }
      router.push(`/dashboard/${companySlug}/creative/${payload.data.document.id}`);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form
      className="mx-auto flex max-w-5xl flex-col gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <div>
        <h1 className="text-xl font-semibold text-[#111111] dark:text-white">Create new artwork</h1>
        <p className="text-sm text-muted-foreground">
          Manual creation uses existing layouts and confirmed assets only. No AI providers are called.
        </p>
      </div>

      <section className={sectionClass}>
        <h2 className="mb-3 flex items-center gap-2 text-sm font-semibold text-[#111111] dark:text-white">
          <LayoutTemplate className="h-4 w-4 text-[#CC2B2B]" aria-hidden />
          Template and format
        </h2>
        <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
          <label className={fieldLabelClass}>
            Saved template
            <select
              className={selectClass}
              value={templateId}
              onChange={(event) => setTemplateId(event.target.value)}
            >
              <option value="">Start from a layout</option>
              {templates.map((template) => (
                <option key={template.id} value={template.id}>
                  {template.name}
                </option>
              ))}
            </select>
          </label>
          <label className={fieldLabelClass}>
            Layout
            <select
              className={selectClass}
              value={form.layoutId}
              onChange={(event) => setForm((current) => ({ ...current, layoutId: event.target.value }))}
            >
              {LAYOUT_IDS.map((id) => (
                <option key={id} value={id}>
                  {id.replaceAll("_", " ")}
                </option>
              ))}
            </select>
          </label>
          <label className={fieldLabelClass}>
            Aspect ratio
            <select
              className={selectClass}
              value={form.aspectRatio}
              onChange={(event) => setForm((current) => ({ ...current, aspectRatio: event.target.value }))}
            >
              {ASPECT_RATIOS.map((ratio) => (
                <option key={ratio} value={ratio}>
                  {ratio}
                </option>
              ))}
            </select>
          </label>
        </div>
      </section>

      <section className={sectionClass}>
        <h2 className="mb-3 flex items-center gap-2 text-sm font-semibold text-[#111111] dark:text-white">
          <ImageIcon className="h-4 w-4 text-[#CC2B2B]" aria-hidden />
          Product and background
        </h2>
        <div className="grid grid-cols-1 gap-3">
          <label className={fieldLabelClass}>
            Confirmed product photograph
            <select
              className={selectClass}
              value={form.productPhotoId}
              onChange={(event) => setForm((current) => ({ ...current, productPhotoId: event.target.value }))}
            >
              <option value="">None — layout without a product cutout</option>
              {photos.map((photo) => (
                <option key={photo.id} value={photo.id}>
                  {photo.sku ? `${photo.sku} · ` : ""}
                  {photo.name}
                </option>
              ))}
            </select>
          </label>
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            <label className={fieldLabelClass}>
              Programmatic background
              <select
                className={selectClass}
                value={form.backgroundStyle}
                onChange={(event) =>
                  setForm((current) => ({
                    ...current,
                    backgroundStyle: event.target.value,
                    backgroundPlateUrl: "",
                  }))
                }
              >
                {programmatic.map((style) => (
                  <option key={style} value={style}>
                    {style.replaceAll("_", " ")}
                  </option>
                ))}
              </select>
            </label>
            <label className={fieldLabelClass}>
              Existing photographic plate
              <select
                className={selectClass}
                value={form.backgroundPlateUrl}
                onChange={(event) =>
                  setForm((current) => ({ ...current, backgroundPlateUrl: event.target.value }))
                }
              >
                <option value="">Use programmatic background</option>
                {backgrounds.map((plate) => (
                  <option key={plate.url} value={plate.url}>
                    {plate.label}
                  </option>
                ))}
              </select>
            </label>
          </div>
        </div>
      </section>

      <section className={sectionClass}>
        <h2 className="mb-3 flex items-center gap-2 text-sm font-semibold text-[#111111] dark:text-white">
          <Type className="h-4 w-4 text-[#CC2B2B]" aria-hidden />
          Copy
        </h2>
        <div className="grid grid-cols-1 gap-3">
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            <label className={fieldLabelClass}>
              Headline
              <Input
                className="mt-1"
                value={form.headline}
                onChange={(event) => setForm((current) => ({ ...current, headline: event.target.value }))}
                required
              />
            </label>
            <label className={fieldLabelClass}>
              CTA
              <Input
                className="mt-1"
                value={form.callToAction}
                onChange={(event) => setForm((current) => ({ ...current, callToAction: event.target.value }))}
              />
            </label>
          </div>
          <label className={fieldLabelClass}>
            Supporting text
            <Textarea
              className="mt-1"
              value={form.supportingText}
              onChange={(event) => setForm((current) => ({ ...current, supportingText: event.target.value }))}
            />
          </label>
          <label className={fieldLabelClass}>
            Verified product facts
            <Textarea
              className="mt-1"
              value={form.facts}
              onChange={(event) => setForm((current) => ({ ...current, facts: event.target.value }))}
              placeholder="One verified fact per line"
            />
          </label>
        </div>
      </section>

      <div className="flex justify-end border-t border-[#E5E7EB] pt-3 dark:border-[#2a2a2a]">
        <Button type="submit" disabled={busy} className="bg-[#CC2B2B] text-white hover:bg-[#B02424]">
          {busy ? "Creating…" : "Create draft"}
        </Button>
      </div>
    </form>
  );
}
