"use client";

import dynamic from "next/dynamic";
import { useCallback, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useCreativeFonts } from "@/components/creative/useCreativeFonts";
import {
  applyCreativeEditorMutation,
  commitCreativeHistory,
  createCreativeHistory,
  documentsEqual,
  nudgeLayer,
  redoCreativeHistory,
  undoCreativeHistory,
  type CreativeHistory,
} from "@/lib/creative/document/editor-state";
import { listEditorLayers } from "@/lib/creative/document/editor-model";
import type { CreativeDocument, CreativeLayer } from "@/lib/creative/document/schema";
import { validateCreativeDocumentClient } from "@/lib/creative/document/validate-client";
import { ASPECT_RATIOS, LAYOUT_IDS, type AspectRatio } from "@/lib/creative/types";
import Link from "next/link";

const CreativeCanvas = dynamic(
  () => import("@/components/creative/CreativeCanvas").then((mod) => mod.CreativeCanvas),
  { ssr: false }
);

type AssetPayload = {
  brand: { logoUrl: string | null; primary: string; secondary: string; accent: string };
  photos: Array<{
    id: string;
    name: string;
    sku: string | null;
    photo_url: string;
    optimized_url: string | null;
    thumbnail_url?: string | null;
    mime_type: string | null;
    has_transparency: boolean | null;
  }>;
  backgrounds: Array<{ postId: string; url: string; label: string }>;
  programmaticBackgrounds: string[];
};

type CreativeEditorProps = {
  companySlug: string;
  recordId: string;
  initialDocument: CreativeDocument;
  initialRevision: number;
  initialStatus?: "draft" | "submitted" | "archived";
};

export function CreativeEditor({
  companySlug,
  recordId,
  initialDocument,
  initialRevision,
  initialStatus = "draft",
}: CreativeEditorProps) {
  const fontsReady = useCreativeFonts();
  const [history, setHistory] = useState<CreativeHistory>(() =>
    createCreativeHistory(initialDocument)
  );
  const [savedDocument, setSavedDocument] = useState(initialDocument);
  const [revision, setRevision] = useState(initialRevision);
  const [selectedId, setSelectedId] = useState<string | null>(
    initialDocument.layers.find((layer) => layer.type === "headline")?.id ?? null
  );
  const [zoom, setZoom] = useState(0.45);
  const [assets, setAssets] = useState<AssetPayload | null>(null);
  const [serverPreviewUrl, setServerPreviewUrl] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [status, setStatus] = useState(initialStatus);
  const [versions, setVersions] = useState<Array<{
    id: string;
    revision: number;
    submitted: boolean;
    previewUrl: string | null;
    createdAt: string;
    authorName: string;
    headline: string;
  }>>([]);
  const [compareIds, setCompareIds] = useState<string[]>([]);
  const readOnly = status !== "draft";

  const document = history.present;
  const layers = useMemo(() => listEditorLayers(document), [document]);
  const selected = document.layers.find((layer) => layer.id === selectedId) ?? null;
  const issues = validateCreativeDocumentClient(document).issues;
  const dirty = !documentsEqual(document, savedDocument);

  const commit = useCallback((next: CreativeDocument) => {
    if (status !== "draft") return;
    setHistory((current) => commitCreativeHistory(current, next));
  }, [status]);

  useEffect(() => {
    void fetch(`/api/creative/documents/${recordId}/versions`)
      .then((response) => response.json())
      .then((payload: { data?: { versions: typeof versions } }) => {
        if (payload.data?.versions) setVersions(payload.data.versions);
      })
      .catch(() => undefined);
  }, [recordId, revision]);

  useEffect(() => {
    void fetch("/api/creative/assets")
      .then((response) => response.json())
      .then((payload: { data?: AssetPayload }) => {
        if (payload.data) setAssets(payload.data);
      })
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      const target = event.target as HTMLElement | null;
      const typing =
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable);
      const meta = event.ctrlKey || event.metaKey;
      if (meta && event.key.toLowerCase() === "z") {
        event.preventDefault();
        setHistory((current) =>
          event.shiftKey ? redoCreativeHistory(current) : undoCreativeHistory(current)
        );
        return;
      }
      if (meta && event.key.toLowerCase() === "y") {
        event.preventDefault();
        setHistory((current) => redoCreativeHistory(current));
        return;
      }
      if (typing) return;
      if (!selectedId) return;
      if (event.key === "Escape") setSelectedId(null);
      if (event.key === "ArrowLeft") {
        event.preventDefault();
        commit(nudgeLayer(document, selectedId, event.shiftKey ? -10 : -1, 0));
      }
      if (event.key === "ArrowRight") {
        event.preventDefault();
        commit(nudgeLayer(document, selectedId, event.shiftKey ? 10 : 1, 0));
      }
      if (event.key === "ArrowUp") {
        event.preventDefault();
        commit(nudgeLayer(document, selectedId, 0, event.shiftKey ? -10 : -1));
      }
      if (event.key === "ArrowDown") {
        event.preventDefault();
        commit(nudgeLayer(document, selectedId, 0, event.shiftKey ? 10 : 1));
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [commit, document, selectedId]);

  async function saveDraft() {
    setBusy("save");
    try {
      const response = await fetch(`/api/creative/documents/${recordId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ expectedRevision: revision, document }),
      });
      const payload = (await response.json()) as {
        data?: { document: { document: CreativeDocument; revision: number } };
        error?: string;
      };
      if (!response.ok || payload.error || !payload.data) {
        toast.error(payload.error ?? "Could not save draft.");
        return;
      }
      setSavedDocument(payload.data.document.document);
      setRevision(payload.data.document.revision);
      setHistory(createCreativeHistory(payload.data.document.document));
      toast.success("Draft saved.");
    } finally {
      setBusy(null);
    }
  }

  async function renderServerPreview() {
    setBusy("preview");
    try {
      const response = await fetch(`/api/creative/documents/${recordId}/preview`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ document }),
      });
      const payload = (await response.json()) as {
        data?: { imageUrl: string; warnings: Array<{ severity: string; message: string }> };
        error?: string;
      };
      if (!response.ok || payload.error || !payload.data) {
        toast.error(payload.error ?? "Server preview failed validation.");
        return;
      }
      setServerPreviewUrl(payload.data.imageUrl);
      toast.success("Official server preview rendered.");
    } finally {
      setBusy(null);
    }
  }

  async function archiveDraft() {
    setBusy("archive");
    try {
      const response = await fetch(`/api/creative/documents/${recordId}/archive`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ expectedRevision: revision }),
      });
      const payload = (await response.json()) as { error?: string };
      if (!response.ok || payload.error) {
        toast.error(payload.error ?? "Could not archive draft.");
        return;
      }
      toast.success("Draft archived. Live artwork was not changed.");
      window.location.href = `/dashboard/${companySlug}/creative`;
    } finally {
      setBusy(null);
    }
  }

  async function submitArtwork() {
    setBusy("submit");
    try {
      const response = await fetch(`/api/creative/documents/${recordId}/submit`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ expectedRevision: revision }),
      });
      const payload = (await response.json()) as { error?: string; data?: { message?: string } };
      if (!response.ok || payload.error) {
        toast.error(payload.error ?? "Could not submit artwork.");
        return;
      }
      setStatus("submitted");
      toast.success(payload.data?.message ?? "Submitted for Gate 2 review.");
    } finally {
      setBusy(null);
    }
  }

  async function saveTemplate() {
    const name = window.prompt("Template name");
    if (!name?.trim()) return;
    setBusy("template");
    try {
      const response = await fetch("/api/creative/templates", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ documentId: recordId, name: name.trim() }),
      });
      const payload = (await response.json()) as { error?: string };
      if (!response.ok || payload.error) {
        toast.error(payload.error ?? "Could not save template.");
        return;
      }
      toast.success("Template saved.");
    } finally {
      setBusy(null);
    }
  }

  async function restoreVersion(versionId: string) {
    setBusy("restore");
    try {
      const response = await fetch(`/api/creative/documents/${recordId}/restore`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ versionId, expectedRevision: revision }),
      });
      const payload = (await response.json()) as {
        data?: { document: { document: CreativeDocument; revision: number } };
        error?: string;
      };
      if (!response.ok || payload.error || !payload.data) {
        toast.error(payload.error ?? "Could not restore version.");
        return;
      }
      setSavedDocument(payload.data.document.document);
      setRevision(payload.data.document.revision);
      setHistory(createCreativeHistory(payload.data.document.document));
      toast.success("Earlier version restored as a new revision.");
    } finally {
      setBusy(null);
    }
  }

  async function downloadArtwork() {
    if (dirty) {
      toast.error("Save the draft before downloading validated artwork.");
      return;
    }
    setBusy("download");
    try {
      const response = await fetch(`/api/creative/documents/${recordId}/download`);
      if (!response.ok) {
        const payload = (await response.json().catch(() => null)) as { error?: string } | null;
        toast.error(payload?.error ?? "Download failed validation.");
        return;
      }
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const link = window.document.createElement("a");
      link.href = url;
      link.download = `creative-${recordId}.jpg`;
      link.click();
      URL.revokeObjectURL(url);
    } finally {
      setBusy(null);
    }
  }

  function updateSelectedBox(patch: Partial<CreativeLayer["box"]>) {
    if (!selected) return;
    commit(
      applyCreativeEditorMutation(document, {
        type: "box",
        layerId: selected.id,
        box: { ...selected.box, ...patch },
      })
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between">
        <div>
          <p className="text-xs uppercase tracking-widest text-muted-foreground">Creative Center</p>
          <h1 className="text-xl font-semibold">{document.copy.headline}</h1>
          <p className="text-sm text-muted-foreground">
            Interactive preview is for editing. Official artwork comes from Server Preview.
          </p>
          {status === "submitted" ? (
            <p className="mt-2 rounded-lg border border-emerald-300 bg-emerald-50 px-3 py-2 text-sm text-emerald-950">
              Submitted artwork. This is not a working draft. Gate 2 review is pending and publication is not authorized.
            </p>
          ) : null}
          {document.provenance.fidelity === "reconstructed" ? (
            <p className="mt-2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-950">
              This document was reconstructed from the existing advertisement. Original measured
              layer boxes were not stored, so the editor does not claim pixel-perfect recovery.
              Live artwork and approvals stay unchanged while you work on this draft.
            </p>
          ) : null}
        </div>
        <div className="flex flex-wrap gap-2">
          <Button type="button" variant="secondary" onClick={() => setHistory((h) => undoCreativeHistory(h))} disabled={history.past.length === 0}>
            Undo
          </Button>
          <Button type="button" variant="secondary" onClick={() => setHistory((h) => redoCreativeHistory(h))} disabled={history.future.length === 0}>
            Redo
          </Button>
          <Button
            type="button"
            variant="outline"
            disabled={!dirty}
            onClick={() => setHistory(createCreativeHistory(savedDocument))}
          >
            Reset unsaved
          </Button>
          <Button type="button" onClick={() => void saveDraft()} disabled={readOnly || busy !== null || !dirty}>
            {busy === "save" ? "Saving…" : "Save draft"}
          </Button>
          <Button type="button" variant="outline" onClick={() => void submitArtwork()} disabled={readOnly || busy !== null || dirty}>
            {busy === "submit" ? "Submitting…" : "Submit to Gate 2"}
          </Button>
          <Button type="button" variant="outline" onClick={() => void saveTemplate()} disabled={busy !== null}>
            Save as template
          </Button>
          <Button type="button" variant="outline" onClick={() => void renderServerPreview()} disabled={busy !== null}>
            {busy === "preview" ? "Rendering…" : "Server Preview"}
          </Button>
          <Button type="button" variant="outline" onClick={() => void downloadArtwork()} disabled={busy !== null}>
            Download
          </Button>
          <Button type="button" variant="outline" onClick={() => void archiveDraft()} disabled={readOnly || busy !== null}>
            Archive draft
          </Button>
        </div>
      </div>

      <div className="grid gap-4 xl:grid-cols-[260px_minmax(0,1fr)_300px]">
        <aside className="surface-card space-y-4 p-4">
          <section>
            <h2 className="text-sm font-semibold">Templates</h2>
            <p className="mt-1 text-xs text-muted-foreground">
              Current layout: {document.layoutId.replaceAll("_", " ")}
            </p>
            <div className="mt-2 space-y-1">
              {LAYOUT_IDS.map((layoutId) => (
                <Link
                  key={layoutId}
                  href={`/dashboard/${companySlug}/creative/new?layout=${layoutId}`}
                  className="block rounded-md px-2 py-1.5 text-xs hover:bg-muted"
                >
                  {layoutId.replaceAll("_", " ")}
                </Link>
              ))}
            </div>
          </section>
          <section>
            <h2 className="text-sm font-semibold">Text</h2>
            <p className="mt-1 text-xs text-muted-foreground">
              Select a text layer, then edit copy in the properties panel.
            </p>
            <div className="mt-2 space-y-1">
              {document.layers
                .filter(
                  (layer) =>
                    layer.type === "headline" ||
                    layer.type === "supporting" ||
                    layer.type === "cta"
                )
                .map((layer) => (
                  <button
                    key={layer.id}
                    type="button"
                    className="block w-full rounded-md px-2 py-1.5 text-left text-xs hover:bg-muted"
                    onClick={() => setSelectedId(layer.id)}
                  >
                    {layer.name}
                  </button>
                ))}
            </div>
          </section>
          <section>
            <h2 className="text-sm font-semibold">Backgrounds</h2>
            <div className="mt-2 grid grid-cols-2 gap-2">
              {(assets?.programmaticBackgrounds ?? []).map((style) => (
                <button
                  key={style}
                  type="button"
                  className="rounded-lg border border-border-subtle px-2 py-2 text-left text-xs hover:bg-muted"
                  onClick={() =>
                    commit(
                      applyCreativeEditorMutation(document, {
                        type: "background",
                        backgroundStyle: style,
                        backgroundPlateUrl: null,
                      })
                    )
                  }
                >
                  {style.replaceAll("_", " ")}
                </button>
              ))}
            </div>
            <div className="mt-2 space-y-2">
              {(assets?.backgrounds ?? []).map((plate) => (
                <button
                  key={plate.url}
                  type="button"
                  className="block w-full overflow-hidden rounded-lg border border-border-subtle"
                  onClick={() =>
                    commit(
                      applyCreativeEditorMutation(document, {
                        type: "background",
                        backgroundPlateUrl: plate.url,
                      })
                    )
                  }
                >
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={plate.url} alt={plate.label} className="h-16 w-full object-cover" />
                </button>
              ))}
            </div>
          </section>
          <section>
            <h2 className="text-sm font-semibold">Product photographs</h2>
            <div className="mt-2 grid grid-cols-2 gap-2">
              {(assets?.photos ?? []).slice(0, 8).map((photo) => (
                <button
                  key={photo.id}
                  type="button"
                  className="overflow-hidden rounded-lg border border-border-subtle"
                  onClick={() =>
                    commit(
                      applyCreativeEditorMutation(document, {
                        type: "product",
                        productPhotoId: photo.id,
                        sku: photo.sku,
                        name: photo.name,
                        assetRef: photo.optimized_url || photo.photo_url,
                        mimeType: photo.mime_type,
                        hasTransparency: photo.has_transparency,
                      })
                    )
                  }
                >
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={photo.thumbnail_url || photo.optimized_url || photo.photo_url}
                    alt={photo.name}
                    className="h-16 w-full object-contain bg-muted"
                  />
                </button>
              ))}
            </div>
          </section>
          <section>
            <h2 className="text-sm font-semibold">Brand assets</h2>
            <p className="mt-1 text-xs text-muted-foreground">
              Official logo stays locked. Brand colours are limited to the approved palette.
            </p>
            <div className="mt-2 flex gap-2">
              {[document.brandTokens.primary, document.brandTokens.secondary, document.brandTokens.accent, document.brandTokens.textOnDark, document.brandTokens.textOnLight].map(
                (color) => (
                  <span key={color} className="h-6 w-6 rounded-full border" style={{ background: color }} title={color} />
                )
              )}
            </div>
          </section>
        </aside>

        <section className="space-y-3">
          <div className="flex items-center justify-between">
            <p className="text-sm font-medium">Interactive preview</p>
            <div className="flex items-center gap-2">
              <label className="flex items-center gap-2 text-xs text-muted-foreground">
                Aspect ratio
                <select
                  className="h-8 rounded-lg border border-border-subtle bg-bg-surface px-2 text-sm text-foreground"
                  value={document.aspectRatio}
                  onChange={(event) =>
                    commit(
                      applyCreativeEditorMutation(document, {
                        type: "aspect",
                        aspectRatio: event.target.value as AspectRatio,
                      })
                    )
                  }
                >
                  {ASPECT_RATIOS.map((ratio) => (
                    <option key={ratio} value={ratio}>
                      {ratio}
                    </option>
                  ))}
                </select>
              </label>
              <Button type="button" size="sm" variant="secondary" onClick={() => setZoom((z) => Math.max(0.2, z - 0.05))}>
                Zoom −
              </Button>
              <span className="text-xs text-muted-foreground">{Math.round(zoom * 100)}%</span>
              <Button type="button" size="sm" variant="secondary" onClick={() => setZoom((z) => Math.min(1, z + 0.05))}>
                Zoom +
              </Button>
            </div>
          </div>
          <CreativeCanvas
            document={document}
            selectedId={selectedId}
            zoom={zoom}
            fontsReady={fontsReady}
            onSelect={setSelectedId}
            onChangeBox={(layerId, box) =>
              commit(applyCreativeEditorMutation(document, { type: "box", layerId, box }))
            }
          />
          {document.assets.originalArtworkUrl || serverPreviewUrl ? (
            <div className="grid gap-3 md:grid-cols-2">
              {document.assets.originalArtworkUrl ? (
                <div className="surface-card p-4">
                  <p className="text-sm font-medium">Original live artwork</p>
                  <p className="text-xs text-muted-foreground">
                    Unchanged production advertisement. Draft edits do not update this file.
                  </p>
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={document.assets.originalArtworkUrl}
                    alt="Original live artwork"
                    className="mt-3 max-h-[480px] w-full object-contain"
                  />
                </div>
              ) : null}
              {serverPreviewUrl ? (
                <div className="surface-card p-4">
                  <p className="text-sm font-medium">Official validated artwork</p>
                  <p className="text-xs text-muted-foreground">
                    Rendered by the existing Sharp/SVG compositor. This is not the interactive canvas.
                  </p>
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={serverPreviewUrl} alt="Official server preview" className="mt-3 max-h-[480px] w-full object-contain" />
                </div>
              ) : null}
            </div>
          ) : null}
          <section className="surface-card space-y-3 p-4">
            <h2 className="text-sm font-semibold">Version history</h2>
            <p className="text-xs text-muted-foreground">
              Working drafts stay editable. Submitted artwork is stored as an immutable version and does not authorize publication.
            </p>
            {versions.length === 0 ? (
              <p className="text-sm text-muted-foreground">Save the draft to create the first artwork version.</p>
            ) : (
              <div className="grid gap-3 md:grid-cols-2">
                {versions.map((version) => (
                  <div key={version.id} className="rounded-lg border border-border-subtle p-3">
                    {version.previewUrl ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={version.previewUrl} alt="" className="mb-2 max-h-40 w-full object-contain" />
                    ) : null}
                    <p className="text-sm font-medium">
                      Revision {version.revision} · {version.submitted ? "Submitted artwork" : "Working draft version"}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      {version.headline} · {version.authorName} · {new Date(version.createdAt).toLocaleString()}
                    </p>
                    <div className="mt-2 flex gap-2">
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() =>
                          setCompareIds((current) =>
                            current.includes(version.id)
                              ? current.filter((id) => id !== version.id)
                              : [...current, version.id].slice(-2)
                          )
                        }
                      >
                        {compareIds.includes(version.id) ? "Selected" : "Compare"}
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="secondary"
                        disabled={readOnly || busy !== null}
                        onClick={() => void restoreVersion(version.id)}
                      >
                        Restore
                      </Button>
                    </div>
                  </div>
                ))}
              </div>
            )}
            {compareIds.length === 2 ? (
              <div className="grid gap-3 md:grid-cols-2">
                {compareIds.map((id) => {
                  const version = versions.find((item) => item.id === id);
                  return version?.previewUrl ? (
                    <div key={id}>
                      <p className="mb-1 text-xs">Revision {version.revision}</p>
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img src={version.previewUrl} alt="" className="max-h-64 w-full object-contain" />
                    </div>
                  ) : null;
                })}
              </div>
            ) : null}
          </section>
        </section>

        <aside className="surface-card space-y-4 p-4">
          <section>
            <h2 className="text-sm font-semibold">Layers</h2>
            <ul className="mt-2 space-y-1">
              {[...layers].reverse().map((layer) => (
                <li key={layer.id}>
                  <button
                    type="button"
                    className={`flex w-full items-center justify-between rounded-md px-2 py-1.5 text-left text-xs ${
                      selectedId === layer.id ? "bg-muted font-medium" : "hover:bg-muted/60"
                    }`}
                    onClick={() => setSelectedId(layer.id)}
                  >
                    <span>{layer.name}</span>
                    <span className="text-muted-foreground">
                      {layer.locked ? "Locked" : layer.visible ? "Visible" : "Hidden"}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </section>

          {selected ? (
            <section className="space-y-2">
              <h2 className="text-sm font-semibold">{selected.name}</h2>
              <div className="grid grid-cols-2 gap-2">
                {(["x", "y", "w", "h"] as const).map((key) => (
                  <label key={key} className="text-xs">
                    {key.toUpperCase()}
                    <Input
                      type="number"
                      value={Math.round(selected.box[key])}
                      disabled={selected.locked}
                      onChange={(event) =>
                        updateSelectedBox({ [key]: Number(event.target.value) })
                      }
                    />
                  </label>
                ))}
              </div>
              {(selected.type === "headline" ||
                selected.type === "supporting" ||
                selected.type === "cta") && (
                <label className="block text-xs">
                  Text
                  <Textarea
                    value={selected.payload.text}
                    disabled={selected.locked}
                    onChange={(event) =>
                      commit(
                        applyCreativeEditorMutation(document, {
                          type: "text",
                          layerId: selected.id,
                          text: event.target.value,
                        })
                      )
                    }
                  />
                </label>
              )}
              {(selected.type === "headline" ||
                selected.type === "supporting" ||
                selected.type === "cta" ||
                selected.type === "facts") && (
                <>
                  <label className="block text-xs">
                    Font size
                    <Input
                      type="number"
                      value={selected.payload.typography.fontSize}
                      disabled={selected.locked}
                      onChange={(event) =>
                        commit(
                          applyCreativeEditorMutation(document, {
                            type: "typography",
                            layerId: selected.id,
                            fontSize: Number(event.target.value),
                          })
                        )
                      }
                    />
                  </label>
                  <label className="block text-xs">
                    Weight
                    <select
                      className="mt-1 h-10 w-full rounded-lg border border-border-subtle bg-bg-surface px-2 text-sm"
                      value={selected.payload.typography.fontWeight}
                      disabled={selected.locked}
                      onChange={(event) =>
                        commit(
                          applyCreativeEditorMutation(document, {
                            type: "typography",
                            layerId: selected.id,
                            fontWeight: Number(event.target.value) as 400 | 500 | 700 | 800,
                          })
                        )
                      }
                    >
                      <option value={400}>Regular</option>
                      <option value={500}>Medium</option>
                      <option value={700}>Bold</option>
                      <option value={800}>Black</option>
                    </select>
                  </label>
                  <label className="block text-xs">
                    Alignment
                    <select
                      className="mt-1 h-10 w-full rounded-lg border border-border-subtle bg-bg-surface px-2 text-sm"
                      value={selected.payload.typography.align}
                      disabled={selected.locked}
                      onChange={(event) =>
                        commit(
                          applyCreativeEditorMutation(document, {
                            type: "typography",
                            layerId: selected.id,
                            align: event.target.value as "start" | "middle" | "end",
                          })
                        )
                      }
                    >
                      <option value="start">Start</option>
                      <option value="middle">Middle</option>
                      <option value="end">End</option>
                    </select>
                  </label>
                  <div className="flex gap-2">
                    {[
                      document.brandTokens.primary,
                      document.brandTokens.secondary,
                      document.brandTokens.accent,
                      document.brandTokens.textOnDark,
                      document.brandTokens.textOnLight,
                    ].map((color) => (
                      <button
                        key={color}
                        type="button"
                        className="h-7 w-7 rounded-full border"
                        style={{ background: color }}
                        aria-label={`Use brand colour ${color}`}
                        onClick={() =>
                          commit(
                            applyCreativeEditorMutation(document, {
                              type: "typography",
                              layerId: selected.id,
                              color,
                            })
                          )
                        }
                      />
                    ))}
                  </div>
                </>
              )}
              {selected.type === "facts" ? (
                <label className="block text-xs">
                  Verified facts
                  <Textarea
                    value={selected.payload.facts.join("\n")}
                    disabled={selected.locked}
                    onChange={(event) =>
                      commit(
                        applyCreativeEditorMutation(document, {
                          type: "facts",
                          facts: event.target.value.split("\n"),
                        })
                      )
                    }
                  />
                </label>
              ) : null}
              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  onClick={() =>
                    commit(
                      applyCreativeEditorMutation(document, {
                        type: "visible",
                        layerId: selected.id,
                        visible: !selected.visible,
                      })
                    )
                  }
                >
                  {selected.visible ? "Hide" : "Show"}
                </Button>
                {selected.type !== "logo" && selected.type !== "background" ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    onClick={() =>
                      commit(
                        applyCreativeEditorMutation(document, {
                          type: "locked",
                          layerId: selected.id,
                          locked: !selected.locked,
                        })
                      )
                    }
                  >
                    {selected.locked ? "Unlock" : "Lock"}
                  </Button>
                ) : null}
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  onClick={() =>
                    commit(
                      applyCreativeEditorMutation(document, {
                        type: "reorder",
                        layerId: selected.id,
                        direction: "up",
                      })
                    )
                  }
                >
                  Bring forward
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  onClick={() =>
                    commit(
                      applyCreativeEditorMutation(document, {
                        type: "reorder",
                        layerId: selected.id,
                        direction: "down",
                      })
                    )
                  }
                >
                  Send back
                </Button>
              </div>
            </section>
          ) : (
            <p className="text-xs text-muted-foreground">Select a layer to edit its properties.</p>
          )}

          <section>
            <h2 className="text-sm font-semibold">Validation</h2>
            {issues.length === 0 ? (
              <p className="mt-1 text-xs text-muted-foreground">No document issues.</p>
            ) : (
              <ul className="mt-2 space-y-1">
                {issues.map((issue) => (
                  <li key={`${issue.code}-${issue.message}`}>
                    <button
                      type="button"
                      className={`w-full rounded-md px-2 py-1 text-left text-xs ${
                        issue.severity === "error"
                          ? "bg-red-50 text-red-800"
                          : "bg-amber-50 text-amber-900"
                      }`}
                      onClick={() => {
                        if (issue.layerId) {
                          setSelectedId(issue.layerId);
                          return;
                        }
                        const match = document.layers.find((layer) =>
                          issue.message.toLowerCase().includes(layer.name.toLowerCase())
                        );
                        if (match) setSelectedId(match.id);
                      }}
                    >
                      {issue.message}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>
          <p className="text-[11px] text-muted-foreground">
            Keyboard: arrows nudge, Shift+arrows nudge farther, Ctrl+Z / Ctrl+Y undo and redo, Esc clears selection.
            Company {companySlug}.
          </p>
        </aside>
      </div>
    </div>
  );
}
