"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import {
  BookOpen,
  FolderOpen,
  LayoutTemplate,
  Megaphone,
  Pencil,
  Plus,
  Sparkles,
  SunMedium,
  Wrench,
} from "lucide-react";

import { Button } from "@/components/ui/button";
import { LAYOUT_IDS, type LayoutId } from "@/lib/creative/types";
import { cn } from "@/lib/utils";

type DocumentRow = {
  id: string;
  status: string;
  revision: number;
  updatedAt: string;
  document: {
    copy: { headline: string };
    provenance: { source: string; fidelity?: string | null };
    layoutId: string;
    aspectRatio: string;
  };
};

type CreativeCenterLandingProps = {
  companySlug: string;
};

const LAYOUT_PREVIEW: Record<
  LayoutId,
  { icon: typeof LayoutTemplate; panel: string; ink: string }
> = {
  product_spotlight: {
    icon: Sparkles,
    panel: "bg-[#111111]",
    ink: "text-white",
  },
  retail_promotion: {
    icon: Megaphone,
    panel: "bg-[#CC2B2B]",
    ink: "text-white",
  },
  educational_graphic: {
    icon: BookOpen,
    panel: "bg-[#F7F4EE]",
    ink: "text-[#111111]",
  },
  technical_highlight: {
    icon: Wrench,
    panel: "bg-[#1C1C1C]",
    ink: "text-white",
  },
  lifestyle_awareness: {
    icon: SunMedium,
    panel: "bg-[#FFF8EB]",
    ink: "text-[#111111]",
  },
  seasonal_campaign: {
    icon: LayoutTemplate,
    panel: "bg-[#2A1212]",
    ink: "text-white",
  },
};

const cardLift =
  "transition duration-200 ease-out hover:-translate-y-0.5 hover:border-tbc-red/50 hover:shadow-[0_10px_24px_rgba(17,17,17,0.08)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tbc-red/30 focus-visible:ring-offset-2";

function TemplatePreview({
  name,
  layoutId,
}: {
  name: string;
  layoutId?: string;
}) {
  const preview =
    layoutId && layoutId in LAYOUT_PREVIEW
      ? LAYOUT_PREVIEW[layoutId as LayoutId]
      : LAYOUT_PREVIEW.product_spotlight;
  const Icon = preview.icon;

  return (
    <div
      className={cn(
        "relative flex h-40 items-end overflow-hidden px-4 py-4",
        preview.panel,
        preview.ink
      )}
    >
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 opacity-30"
        style={{
          backgroundImage:
            "linear-gradient(135deg, rgba(255,255,255,0.16) 0 1px, transparent 1px 14px), linear-gradient(45deg, rgba(245,160,0,0.18) 0 1px, transparent 1px 18px)",
        }}
      />
      <div
        aria-hidden="true"
        className="absolute right-4 top-4 flex h-10 w-10 items-center justify-center rounded-xl border border-white/20 bg-white/10"
      >
        <Icon className="h-5 w-5" />
      </div>
      <p className="relative max-w-[80%] text-sm font-semibold leading-snug">{name}</p>
    </div>
  );
}

export function CreativeCenterLanding({ companySlug }: CreativeCenterLandingProps) {
  const [documents, setDocuments] = useState<DocumentRow[]>([]);
  const [templates, setTemplates] = useState<Array<{ id: string; name: string; previewUrl: string | null; active: boolean }>>([]);
  const [error, setError] = useState<string | null>(null);
  const base = `/dashboard/${companySlug}/creative`;

  useEffect(() => {
    void Promise.all([
      fetch("/api/creative/documents").then((response) => response.json()),
      fetch("/api/creative/templates").then((response) => response.json()),
    ])
      .then(([documentsPayload, templatesPayload]: [
        { data?: { documents: DocumentRow[] }; error?: string },
        { data?: { templates: Array<{ id: string; name: string; previewUrl: string | null; active: boolean }> }; error?: string },
      ]) => {
        if (documentsPayload.error) {
          setError(documentsPayload.error);
          return;
        }
        setDocuments(documentsPayload.data?.documents ?? []);
        setTemplates(templatesPayload.data?.templates ?? []);
      })
      .catch(() => setError("Could not load Creative Center drafts."));
  }, []);

  return (
    <div className="mx-auto max-w-7xl space-y-8">
      <div className="border-b border-[#E5E7EB] pb-5 dark:border-[#2a2a2a]">
        <h1 className="text-3xl font-semibold tracking-tight text-[#111111] dark:text-white">Creative Center</h1>
        <p className="mt-2 max-w-2xl text-sm leading-6 text-[#6B7280]">
          Create, edit and preview static advertisements without changing live campaign artwork.
        </p>
      </div>

      {error ? (
        <div className="rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-950">
          {error}
        </div>
      ) : null}

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Link href={`${base}/new`} className={cn("surface-card group flex flex-col p-5", cardLift)}>
          <span className="mb-4 flex h-10 w-10 items-center justify-center rounded-xl bg-tbc-red text-white shadow-sm">
            <Plus className="h-5 w-5" aria-hidden="true" />
          </span>
          <h2 className="font-semibold text-[#111111] dark:text-white">Create new artwork</h2>
          <p className="mt-1 text-sm leading-6 text-[#6B7280]">
            Build a branded still from a layout, confirmed product photo and operator copy.
          </p>
        </Link>
        <Link href={`/dashboard/${companySlug}/approve`} className={cn("surface-card group flex flex-col p-5", cardLift)}>
          <span className="mb-4 flex h-10 w-10 items-center justify-center rounded-xl bg-[#111111] text-white shadow-sm">
            <Pencil className="h-5 w-5" aria-hidden="true" />
          </span>
          <h2 className="font-semibold text-[#111111] dark:text-white">Edit existing artwork</h2>
          <p className="mt-1 text-sm leading-6 text-[#6B7280]">
            Open a produced static advertisement from Content Workspace.
          </p>
        </Link>
        <a href="#drafts" className={cn("surface-card group flex flex-col p-5", cardLift)}>
          <span className="mb-4 flex h-10 w-10 items-center justify-center rounded-xl bg-[#F3F4F6] text-[#111111] shadow-sm dark:bg-[#1f1f1f] dark:text-white">
            <FolderOpen className="h-5 w-5" aria-hidden="true" />
          </span>
          <h2 className="font-semibold text-[#111111] dark:text-white">My drafts and creatives</h2>
          <p className="mt-1 text-sm leading-6 text-[#6B7280]">
            Reload saved working drafts without touching approvals.
          </p>
        </a>
        <a href="#templates" className={cn("surface-card group flex flex-col p-5", cardLift)}>
          <span className="mb-4 flex h-10 w-10 items-center justify-center rounded-xl bg-tbc-amber-light text-[#8A5A00] shadow-sm">
            <LayoutTemplate className="h-5 w-5" aria-hidden="true" />
          </span>
          <h2 className="font-semibold text-[#111111] dark:text-white">Branded templates</h2>
          <p className="mt-1 text-sm leading-6 text-[#6B7280]">
            Start from an existing Tropical Battery layout and brand tokens.
          </p>
        </a>
      </div>

      <section id="templates" className="space-y-4">
        <div>
          <h2 className="text-xl font-semibold tracking-tight text-[#111111] dark:text-white">Branded templates</h2>
          <div className="mt-2 h-0.5 w-10 rounded-full bg-tbc-red" />
        </div>
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
          {templates.map((template) => (
            <div key={template.id} className={cn("surface-card overflow-hidden", cardLift)}>
              <div className="relative">
                {template.previewUrl ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={template.previewUrl}
                    alt={template.name}
                    className="h-40 w-full bg-[#F7F4EE] object-contain"
                  />
                ) : (
                  <TemplatePreview name={template.name} />
                )}
                {template.active ? (
                  <span className="absolute left-3 top-3 rounded-full bg-tbc-amber px-2.5 py-0.5 text-[11px] font-semibold uppercase tracking-wide text-[#111111]">
                    Active
                  </span>
                ) : null}
              </div>
              <div className="p-4">
                <p className="font-medium text-[#111111] dark:text-white">{template.name}</p>
                <p className="mt-1 text-xs text-[#6B7280]">
                  {template.active ? "Active branded template" : "Deactivated template"}
                </p>
                <div className="mt-4 flex flex-wrap gap-2">
                  {template.active ? (
                    <Button asChild size="sm">
                      <Link href={`${base}/new?template=${template.id}`}>
                        Use template
                      </Link>
                    </Button>
                  ) : null}
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      void fetch("/api/creative/templates", {
                        method: "PATCH",
                        headers: { "Content-Type": "application/json" },
                        body: JSON.stringify({ templateId: template.id, active: !template.active }),
                      }).then(() => {
                        setTemplates((current) =>
                          current.map((item) =>
                            item.id === template.id ? { ...item, active: !item.active } : item
                          )
                        );
                      });
                    }}
                  >
                    {template.active ? "Deactivate" : "Reactivate"}
                  </Button>
                </div>
              </div>
            </div>
          ))}
          {LAYOUT_IDS.map((layoutId) => (
            <Link
              key={layoutId}
              href={`${base}/new?layout=${layoutId}`}
              className={cn("surface-card group overflow-hidden", cardLift)}
            >
              <TemplatePreview name={layoutId.replaceAll("_", " ")} layoutId={layoutId} />
              <div className="p-4">
                <p className="font-medium capitalize text-[#111111] dark:text-white">{layoutId.replaceAll("_", " ")}</p>
                <p className="mt-1 text-xs text-[#6B7280]">Existing branded layout.</p>
              </div>
            </Link>
          ))}
        </div>
      </section>

      <section id="drafts" className="space-y-4">
        <div>
          <h2 className="text-xl font-semibold tracking-tight text-[#111111] dark:text-white">Drafts and creatives</h2>
          <div className="mt-2 h-0.5 w-10 rounded-full bg-tbc-red" />
        </div>
        {documents.length === 0 ? (
          <div className="surface-card border-dashed px-6 py-12 text-center text-sm text-[#6B7280]">
            No saved drafts yet.
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            {documents.map((row) => (
              <Link key={row.id} href={`${base}/${row.id}`} className={cn("surface-card flex flex-col gap-3 p-5", cardLift)}>
                <div className="flex items-start justify-between gap-3">
                  <p className="font-medium text-[#111111] dark:text-white">{row.document.copy.headline}</p>
                  <span
                    className={cn(
                      "shrink-0 rounded-full px-2.5 py-0.5 text-[11px] font-medium",
                      row.status === "submitted"
                        ? "bg-tbc-red-light text-tbc-red"
                        : "bg-[#F3F4F6] text-[#111111] dark:bg-[#1f1f1f] dark:text-white"
                    )}
                  >
                    {row.status === "submitted" ? "Submitted artwork" : "Working draft"}
                  </span>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  <span className="rounded-full border border-[#E5E7EB] bg-[#F9FAFB] px-2.5 py-0.5 text-[11px] text-[#4B5563] dark:border-[#2a2a2a] dark:bg-[#161616] dark:text-[#D1D5DB]">
                    {row.document.layoutId}
                  </span>
                  <span className="rounded-full border border-[#E5E7EB] bg-[#F9FAFB] px-2.5 py-0.5 text-[11px] text-[#4B5563] dark:border-[#2a2a2a] dark:bg-[#161616] dark:text-[#D1D5DB]">
                    {row.document.aspectRatio}
                  </span>
                  <span className="rounded-full border border-[#E5E7EB] bg-[#F9FAFB] px-2.5 py-0.5 text-[11px] text-[#4B5563] dark:border-[#2a2a2a] dark:bg-[#161616] dark:text-[#D1D5DB]">
                    revision {row.revision}
                  </span>
                  {row.document.provenance.fidelity === "reconstructed" ? (
                    <span className="rounded-full border border-amber-200 bg-tbc-amber-light px-2.5 py-0.5 text-[11px] text-[#8A5A00]">
                      reconstructed
                    </span>
                  ) : null}
                </div>
              </Link>
            ))}
          </div>
        )}
      </section>

      <Button asChild>
        <Link href={`${base}/new`}>Create new artwork</Link>
      </Button>
    </div>
  );
}
