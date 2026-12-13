"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import {
  Bolt,
  Calendar,
  FileImage,
  FolderOpen,
  LayoutTemplate,
  Lightbulb,
  Pencil,
  Plus,
  Spotlight,
  Sun,
  Tag,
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
    icon: Spotlight,
    panel: "bg-[#111111]",
    ink: "text-white",
  },
  retail_promotion: {
    icon: Tag,
    panel: "bg-[#CC2B2B]",
    ink: "text-white",
  },
  educational_graphic: {
    icon: Lightbulb,
    panel: "bg-[#F5A000]",
    ink: "text-[#111111]",
  },
  technical_highlight: {
    icon: Bolt,
    panel: "bg-[#111111]",
    ink: "text-white",
  },
  lifestyle_awareness: {
    icon: Sun,
    panel: "bg-[#F8D4D4]",
    ink: "text-[#111111]",
  },
  seasonal_campaign: {
    icon: Calendar,
    panel: "bg-[#F5A000]",
    ink: "text-[#111111]",
  },
};

const cardSurface =
  "rounded-[12px] border-[0.5px] border-[#E5E7EB] bg-white shadow-[0_1px_2px_rgba(17,17,17,0.05),0_6px_16px_rgba(17,17,17,0.04)] transition duration-200 ease-out hover:-translate-y-0.5 hover:border-[#CC2B2B] hover:shadow-[0_8px_20px_rgba(17,17,17,0.08)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#CC2B2B]/30 focus-visible:ring-offset-2 dark:border-[#2a2a2a] dark:bg-[#161616]";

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
        "flex h-full w-full flex-col items-center justify-center gap-2 overflow-hidden px-4",
        preview.panel,
        preview.ink
      )}
    >
      <Icon className="h-7 w-7" aria-hidden="true" />
      <p className="max-w-full truncate text-center text-xs font-medium capitalize">{name}</p>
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
        <h1 className="text-[28px] font-semibold tracking-tight text-[#111111] dark:text-white">Creative Center</h1>
        <p className="mt-2 max-w-2xl text-sm leading-6 text-[#6B7280]">
          Create, edit and preview static advertisements without changing live campaign artwork.
        </p>
      </div>

      {error ? (
        <div className="rounded-[12px] border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-950">
          {error}
        </div>
      ) : null}

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Link href={`${base}/new`} className={cn(cardSurface, "flex flex-col p-4")}>
          <span className="mb-3 flex h-9 w-9 items-center justify-center rounded-[10px] bg-[#FDF2F2] text-[#CC2B2B]">
            <Plus className="h-4 w-4" aria-hidden="true" />
          </span>
          <h2 className="text-[15px] font-medium text-[#111111] dark:text-white">Create new artwork</h2>
          <p className="mt-1 text-sm leading-5 text-[#6B7280]">
            Build a branded still from a layout, confirmed product photo and operator copy.
          </p>
        </Link>
        <Link href={`/dashboard/${companySlug}/approve`} className={cn(cardSurface, "flex flex-col p-4")}>
          <span className="mb-3 flex h-9 w-9 items-center justify-center rounded-[10px] bg-[#F3F4F6] text-[#111111] dark:bg-[#1f1f1f] dark:text-white">
            <Pencil className="h-4 w-4" aria-hidden="true" />
          </span>
          <h2 className="text-[15px] font-medium text-[#111111] dark:text-white">Edit existing artwork</h2>
          <p className="mt-1 text-sm leading-5 text-[#6B7280]">
            Open a produced static advertisement from Content Workspace.
          </p>
        </Link>
        <a href="#drafts" className={cn(cardSurface, "flex flex-col p-4")}>
          <span className="mb-3 flex h-9 w-9 items-center justify-center rounded-[10px] bg-[#F3F4F6] text-[#111111] dark:bg-[#1f1f1f] dark:text-white">
            <FolderOpen className="h-4 w-4" aria-hidden="true" />
          </span>
          <h2 className="text-[15px] font-medium text-[#111111] dark:text-white">My drafts and creatives</h2>
          <p className="mt-1 text-sm leading-5 text-[#6B7280]">
            Reload saved working drafts without touching approvals.
          </p>
        </a>
        <a href="#templates" className={cn(cardSurface, "flex flex-col p-4")}>
          <span className="mb-3 flex h-9 w-9 items-center justify-center rounded-[10px] bg-[#FFF8EB] text-[#8A5A00]">
            <LayoutTemplate className="h-4 w-4" aria-hidden="true" />
          </span>
          <h2 className="text-[15px] font-medium text-[#111111] dark:text-white">Branded templates</h2>
          <p className="mt-1 text-sm leading-5 text-[#6B7280]">
            Start from an existing Tropical Battery layout and brand tokens.
          </p>
        </a>
      </div>

      <section id="templates" className="space-y-4">
        <div>
          <h2 className="text-xl font-semibold tracking-tight text-[#111111] dark:text-white">Branded templates</h2>
          <div className="mt-2 h-0.5 w-8 rounded-full bg-[#CC2B2B]" />
        </div>
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-4">
          {templates.map((template) => (
            <div key={template.id} className={cn(cardSurface, "overflow-hidden")}>
              <div className="relative aspect-[4/3] overflow-hidden rounded-t-[12px] bg-white dark:bg-[#161616]">
                {template.previewUrl ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={template.previewUrl}
                    alt={template.name}
                    className="h-full w-full object-contain"
                  />
                ) : (
                  <TemplatePreview name={template.name} />
                )}
                {template.active ? (
                  <span className="absolute left-2.5 top-2.5 z-10 rounded-full bg-white/95 px-2 py-0.5 text-[11px] font-medium text-[#111111] shadow-sm">
                    Active
                  </span>
                ) : null}
              </div>
              <div className="p-3">
                <p className="text-[15px] font-medium leading-5 text-[#111111] dark:text-white">{template.name}</p>
                <p className="mt-[3px] text-xs leading-4 text-[#6B7280]">
                  {template.active ? "Active branded template" : "Deactivated template"}
                </p>
                <div className="mt-3 flex flex-wrap gap-2">
                  {template.active ? (
                    <Button asChild size="sm" className="h-8 rounded-[10px] px-3">
                      <Link href={`${base}/new?template=${template.id}`}>
                        Use template
                      </Link>
                    </Button>
                  ) : null}
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="h-8 rounded-[10px] border-[0.5px] border-[#E5E7EB] px-3 text-[#111111] hover:bg-[#F3F4F6] dark:border-[#2a2a2a] dark:text-white"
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
              className={cn(cardSurface, "overflow-hidden")}
            >
              <div className="aspect-[4/3] overflow-hidden rounded-t-[12px] bg-white dark:bg-[#161616]">
                <TemplatePreview name={layoutId.replaceAll("_", " ")} layoutId={layoutId} />
              </div>
              <div className="p-3">
                <p className="text-[15px] font-medium capitalize leading-5 text-[#111111] dark:text-white">
                  {layoutId.replaceAll("_", " ")}
                </p>
                <p className="mt-[3px] text-xs leading-4 text-[#6B7280]">Existing branded layout.</p>
              </div>
            </Link>
          ))}
        </div>
      </section>

      <section id="drafts" className="space-y-4">
        <div>
          <h2 className="text-xl font-semibold tracking-tight text-[#111111] dark:text-white">Drafts and creatives</h2>
          <div className="mt-2 h-0.5 w-8 rounded-full bg-[#CC2B2B]" />
        </div>
        {documents.length === 0 ? (
          <div className={cn(cardSurface, "border-dashed px-6 py-12 text-center text-sm text-[#6B7280]")}>
            No saved drafts yet.
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            {documents.map((row) => (
              <Link
                key={row.id}
                href={`${base}/${row.id}`}
                className={cn(cardSurface, "flex items-start gap-3 p-[14px]")}
              >
                <span
                  className={cn(
                    "mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-[10px]",
                    row.status === "submitted"
                      ? "bg-[#FDF2F2] text-[#CC2B2B]"
                      : "bg-[#F3F4F6] text-[#111111] dark:bg-[#1f1f1f] dark:text-white"
                  )}
                >
                  <FileImage className="h-4 w-4" aria-hidden="true" />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block text-[15px] font-medium leading-5 text-[#111111] dark:text-white">
                    {row.document.copy.headline}
                  </span>
                  <span className="mt-2 flex flex-wrap gap-1.5">
                    <span
                      className={cn(
                        "rounded-full px-2 py-0.5 text-[11px] font-medium",
                        row.status === "submitted"
                          ? "bg-[#FDF2F2] text-[#CC2B2B]"
                          : "bg-[#F3F4F6] text-[#4B5563] dark:bg-[#1f1f1f] dark:text-[#D1D5DB]"
                      )}
                    >
                      {row.status === "submitted" ? "Submitted artwork" : "Working draft"}
                    </span>
                    <span className="rounded-full bg-[#F9FAFB] px-2 py-0.5 text-[11px] text-[#4B5563] dark:bg-[#1f1f1f] dark:text-[#D1D5DB]">
                      {row.document.layoutId}
                    </span>
                    <span className="rounded-full bg-[#F9FAFB] px-2 py-0.5 text-[11px] text-[#4B5563] dark:bg-[#1f1f1f] dark:text-[#D1D5DB]">
                      {row.document.aspectRatio}
                    </span>
                    <span className="rounded-full bg-[#F9FAFB] px-2 py-0.5 text-[11px] text-[#4B5563] dark:bg-[#1f1f1f] dark:text-[#D1D5DB]">
                      revision {row.revision}
                    </span>
                    {row.document.provenance.fidelity === "reconstructed" ? (
                      <span className="rounded-full bg-[#FFF8EB] px-2 py-0.5 text-[11px] text-[#8A5A00]">
                        reconstructed
                      </span>
                    ) : null}
                  </span>
                </span>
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
