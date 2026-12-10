"use client";

import {
  ImageIcon,
  LayoutGrid,
  List,
  Loader2,
  Plus,
  RefreshCw,
  Search,
  Trash2,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import type { ProductPhoto } from "@/lib/supabase/types";
import type { EnrichedProductPhoto } from "@/lib/products/overstock-review";
import { cn } from "@/lib/utils";

type ProductPhotoLibraryProps = {
  companySlug: string;
  initialFilter?: MatchFilter;
};

type MatchFilter =
  | "all"
  | "overstock_priority"
  | "suggested"
  | "ambiguous"
  | "unmatched"
  | "confirmed";
type ViewMode = "grid" | "table";
type PageSize = 24 | 48 | "all";

type SyncPreview = {
  discovered: number;
  registered: number;
  unregistered: number;
  summary: {
    suggested: number;
    ambiguous: number;
    unmatched: number;
  };
  items: Array<{
    path: string;
    filename: string;
    sizeBytes: number | null;
    mimeType: string | null;
    alreadyRegistered: boolean;
    matchStatus: string;
    suggestedSku: string | null;
    suggestedName: string | null;
    detectedIdentifier: string;
    polarity: string | null;
    alternatives: Array<{ sku: string; name: string; reason: string }>;
    notes: string | null;
  }>;
};

type SyncBatchResult = {
  runId: string;
  status: string;
  processed: number;
  registered: number;
  optimized: number;
  errors: Array<{ path: string; message: string }>;
  cursorPath: string | null;
  done: boolean;
};

const ACCEPTED_TYPES = ["image/png", "image/jpeg", "image/webp"];
const MAX_SIZE_MB = 10;

function thumbSrc(photo: ProductPhoto): string {
  return photo.thumbnail_url || photo.optimized_url || photo.photo_url;
}

function previewSrc(photo: ProductPhoto, preferOriginal: boolean): string {
  if (preferOriginal) {
    return photo.photo_url;
  }
  return photo.optimized_url || photo.photo_url;
}

function matchBadgeClass(status: string): string {
  switch (status) {
    case "confirmed":
      return "bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300";
    case "suggested":
      return "bg-sky-100 text-sky-800 dark:bg-sky-950 dark:text-sky-300";
    case "ambiguous":
      return "bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-300";
    case "unmatched":
      return "bg-slate-200 text-slate-700 dark:bg-slate-800 dark:text-slate-300";
    default:
      return "bg-slate-200 text-slate-700 dark:bg-slate-800 dark:text-slate-300";
  }
}

function skuLabel(photo: ProductPhoto): string {
  if (photo.sku) {
    return photo.sku;
  }
  if (photo.suggested_sku) {
    return `Suggested ${photo.suggested_sku}`;
  }
  return "No SKU";
}

export function ProductPhotoLibrary({
  companySlug,
  initialFilter = "all",
}: ProductPhotoLibraryProps) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const bulkInputRef = useRef<HTMLInputElement>(null);
  const [photos, setPhotos] = useState<EnrichedProductPhoto[]>([]);
  const [loading, setLoading] = useState(true);
  const [adding, setAdding] = useState(false);
  const [showAddForm, setShowAddForm] = useState(false);
  const [newName, setNewName] = useState("");
  const [newDescription, setNewDescription] = useState("");
  const [pendingFile, setPendingFile] = useState<File | null>(null);
  const [pendingPreview, setPendingPreview] = useState<string | null>(null);
  const [updatingId, setUpdatingId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [matchFilter, setMatchFilter] = useState<MatchFilter>(initialFilter);
  const [viewMode, setViewMode] = useState<ViewMode>("grid");
  const [pageSize, setPageSize] = useState<PageSize>(24);
  const [page, setPage] = useState(1);
  const [syncPreview, setSyncPreview] = useState<SyncPreview | null>(null);
  const [syncLoading, setSyncLoading] = useState(false);
  const [syncRunning, setSyncRunning] = useState(false);
  const [syncProgress, setSyncProgress] = useState<string | null>(null);
  const [confirmSkuById, setConfirmSkuById] = useState<Record<string, string>>(
    {}
  );
  const [showOriginalById, setShowOriginalById] = useState<
    Record<string, boolean>
  >({});

  const apiBase = `/api/dashboard/${companySlug}/product-photos`;

  const loadPhotos = useCallback(async () => {
    setLoading(true);
    try {
      const response = await fetch(`${apiBase}?includeOverstock=true`);
      const payload = (await response.json()) as {
        data: EnrichedProductPhoto[] | null;
        error: string | null;
      };

      if (!response.ok || payload.error) {
        throw new Error(payload.error ?? "Failed to load product photos.");
      }

      setPhotos(payload.data ?? []);
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Failed to load product photos.";
      toast.error(message);
    } finally {
      setLoading(false);
    }
  }, [apiBase]);

  useEffect(() => {
    void loadPhotos();
  }, [loadPhotos]);

  useEffect(() => {
    return () => {
      if (pendingPreview) {
        URL.revokeObjectURL(pendingPreview);
      }
    };
  }, [pendingPreview]);

  useEffect(() => {
    setPage(1);
  }, [search, matchFilter, pageSize]);

  const statusCounts = useMemo(() => {
    const counts = {
      total: photos.length,
      overstockPriority: 0,
      suggested: 0,
      ambiguous: 0,
      unmatched: 0,
      confirmed: 0,
      error: 0,
      active: 0,
      inactive: 0,
    };
    for (const photo of photos) {
      if (photo.overstock?.isOverstockPriority) {
        counts.overstockPriority += 1;
      }
      if (photo.match_status in counts) {
        counts[photo.match_status as keyof typeof counts] += 1;
      }
      if (photo.processing_status === "error") {
        counts.error += 1;
      }
      if (photo.active) {
        counts.active += 1;
      } else {
        counts.inactive += 1;
      }
    }
    return counts;
  }, [photos]);

  const filteredPhotos = useMemo(() => {
    const needle = search.trim().toLowerCase();
    return photos.filter((photo) => {
      if (matchFilter === "overstock_priority") {
        if (!photo.overstock?.isOverstockPriority) return false;
      } else if (matchFilter !== "all" && photo.match_status !== matchFilter) {
        return false;
      }
      if (!needle) {
        return true;
      }
      const haystack = [
        photo.name,
        photo.description,
        photo.sku,
        photo.suggested_sku,
        photo.original_filename,
        photo.original_storage_path,
        photo.match_status,
        photo.overstock?.inventoryDescription,
        photo.overstock?.sku,
      ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      return haystack.includes(needle);
    });
  }, [photos, search, matchFilter]);

  const totalPages = useMemo(() => {
    if (pageSize === "all") {
      return 1;
    }
    return Math.max(1, Math.ceil(filteredPhotos.length / pageSize));
  }, [filteredPhotos.length, pageSize]);

  const pagedPhotos = useMemo(() => {
    if (pageSize === "all") {
      return filteredPhotos;
    }
    const start = (page - 1) * pageSize;
    return filteredPhotos.slice(start, start + pageSize);
  }, [filteredPhotos, page, pageSize]);

  function resetAddForm() {
    setShowAddForm(false);
    setNewName("");
    setNewDescription("");
    setPendingFile(null);
    if (pendingPreview) {
      URL.revokeObjectURL(pendingPreview);
    }
    setPendingPreview(null);
    if (fileInputRef.current) {
      fileInputRef.current.value = "";
    }
  }

  function handleFileSelect(file: File | undefined) {
    if (!file) {
      return;
    }

    if (!ACCEPTED_TYPES.includes(file.type)) {
      toast.error("Please upload a PNG, JPG, or WEBP file.");
      return;
    }

    if (file.size > MAX_SIZE_MB * 1024 * 1024) {
      toast.error(`Photo must be under ${MAX_SIZE_MB}MB.`);
      return;
    }

    setPendingFile(file);
    if (pendingPreview) {
      URL.revokeObjectURL(pendingPreview);
    }
    setPendingPreview(URL.createObjectURL(file));
  }

  async function handleAddPhoto() {
    if (!pendingFile) {
      toast.error("Please select a product photo.");
      return;
    }

    if (!newName.trim()) {
      toast.error("Product name is required.");
      return;
    }

    setAdding(true);
    try {
      const formData = new FormData();
      formData.append("file", pendingFile);
      formData.append("name", newName.trim());
      if (newDescription.trim()) {
        formData.append("description", newDescription.trim());
      }

      const response = await fetch(apiBase, {
        method: "POST",
        body: formData,
      });

      const payload = (await response.json()) as {
        data: ProductPhoto | null;
        error: string | null;
      };

      if (!response.ok || payload.error) {
        throw new Error(payload.error ?? "Failed to add product photo.");
      }

      toast.success("Product photo added.");
      resetAddForm();
      await loadPhotos();
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Failed to add product photo.";
      toast.error(message);
    } finally {
      setAdding(false);
    }
  }

  async function handleBulkUpload(fileList: FileList | null) {
    if (!fileList || fileList.length === 0) {
      return;
    }

    const files = Array.from(fileList);
    for (const file of files) {
      if (!ACCEPTED_TYPES.includes(file.type)) {
        toast.error(`${file.name}: PNG, JPG, or WEBP only.`);
        return;
      }
      if (file.size > MAX_SIZE_MB * 1024 * 1024) {
        toast.error(`${file.name}: must be under ${MAX_SIZE_MB}MB.`);
        return;
      }
    }

    setAdding(true);
    try {
      const formData = new FormData();
      for (const file of files) {
        formData.append("files", file);
      }

      const response = await fetch(apiBase, {
        method: "POST",
        body: formData,
      });

      const payload = (await response.json()) as {
        data:
          | ProductPhoto
          | {
              photos: ProductPhoto[];
              errors: Array<{ filename: string; message: string }>;
            }
          | null;
        error: string | null;
      };

      if (!response.ok || payload.error) {
        throw new Error(payload.error ?? "Bulk upload failed.");
      }

      const bulk =
        payload.data &&
        typeof payload.data === "object" &&
        "photos" in payload.data
          ? payload.data
          : null;

      if (bulk) {
        const errCount = bulk.errors?.length ?? 0;
        toast.success(
          `Uploaded ${bulk.photos.length} photo(s)${errCount ? `, ${errCount} failed` : ""}.`
        );
      } else {
        toast.success("Product photos uploaded.");
      }

      await loadPhotos();
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Bulk upload failed.";
      toast.error(message);
    } finally {
      setAdding(false);
      if (bulkInputRef.current) {
        bulkInputRef.current.value = "";
      }
    }
  }

  async function handleToggleActive(photo: ProductPhoto) {
    setUpdatingId(photo.id);
    try {
      const response = await fetch(apiBase, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: photo.id, active: !photo.active }),
      });

      const payload = (await response.json()) as {
        data: ProductPhoto | null;
        error: string | null;
      };

      if (!response.ok || payload.error) {
        throw new Error(payload.error ?? "Failed to update product photo.");
      }

      if (payload.data) {
        setPhotos((current) =>
          current.map((item) =>
            item.id === photo.id
              ? { ...payload.data!, overstock: item.overstock }
              : item
          )
        );
      }
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Failed to update product photo.";
      toast.error(message);
    } finally {
      setUpdatingId(null);
    }
  }

  async function handleConfirmMatch(photo: ProductPhoto) {
    const sku =
      confirmSkuById[photo.id]?.trim() || photo.suggested_sku?.trim() || "";
    if (!sku) {
      toast.error("Enter a SKU to confirm.");
      return;
    }

    setUpdatingId(photo.id);
    try {
      const response = await fetch(`${apiBase}/confirm`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: photo.id,
          sku,
          makePrimary: true,
          activate: true,
        }),
      });
      const payload = (await response.json()) as {
        data: ProductPhoto | null;
        error: string | null;
      };
      if (!response.ok || payload.error) {
        throw new Error(payload.error ?? "Failed to confirm match.");
      }
      toast.success(`Confirmed SKU ${sku}.`);
      await loadPhotos();
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : "Failed to confirm match."
      );
    } finally {
      setUpdatingId(null);
    }
  }

  async function handleSetRole(
    photo: ProductPhoto,
    role: "primary" | "alternate" | "detail"
  ) {
    setUpdatingId(photo.id);
    try {
      const response = await fetch(`${apiBase}/role`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: photo.id, role }),
      });
      const payload = (await response.json()) as {
        data: ProductPhoto | null;
        error: string | null;
      };
      if (!response.ok || payload.error) {
        throw new Error(payload.error ?? "Failed to update role.");
      }
      if (payload.data) {
        setPhotos((current) =>
          current.map((item) =>
            item.id === photo.id
              ? { ...payload.data!, overstock: item.overstock }
              : item
          )
        );
      }
      toast.success(`Role set to ${role}.`);
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : "Failed to update role."
      );
    } finally {
      setUpdatingId(null);
    }
  }

  async function handleRetryProcess(photo: ProductPhoto) {
    setUpdatingId(photo.id);
    try {
      const response = await fetch(`${apiBase}/process`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: photo.id }),
      });
      const payload = (await response.json()) as {
        data: ProductPhoto | null;
        error: string | null;
      };
      if (!response.ok || payload.error) {
        throw new Error(payload.error ?? "Reprocess failed.");
      }
      toast.success("Processing retried.");
      await loadPhotos();
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : "Reprocess failed."
      );
    } finally {
      setUpdatingId(null);
    }
  }

  async function handleDelete(photoId: string) {
    setDeletingId(photoId);
    try {
      const response = await fetch(`${apiBase}?id=${photoId}`, {
        method: "DELETE",
      });

      const payload = (await response.json()) as {
        data: { id: string } | null;
        error: string | null;
      };

      if (!response.ok || payload.error) {
        throw new Error(payload.error ?? "Failed to delete product photo.");
      }

      setPhotos((current) => current.filter((item) => item.id !== photoId));
      toast.success("Product photo removed.");
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Failed to delete product photo.";
      toast.error(message);
    } finally {
      setDeletingId(null);
    }
  }

  async function handleSyncPreview() {
    setSyncLoading(true);
    try {
      const response = await fetch(`${apiBase}/sync`);
      const payload = (await response.json()) as {
        data: SyncPreview | null;
        error: string | null;
      };
      if (!response.ok || payload.error || !payload.data) {
        throw new Error(payload.error ?? "Failed to preview sync.");
      }
      setSyncPreview(payload.data);
      toast.success(
        `Found ${payload.data.discovered} images (${payload.data.unregistered} unregistered).`
      );
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : "Failed to preview sync."
      );
    } finally {
      setSyncLoading(false);
    }
  }

  async function handleSyncRun() {
    if (
      !syncPreview ||
      !window.confirm(
        `Register and process ${syncPreview.unregistered} unregistered image(s) from Storage in batches? Originals will not be deleted.`
      )
    ) {
      return;
    }

    setSyncRunning(true);
    setSyncProgress("Starting sync…");
    try {
      let runId: string | null = null;
      let done = false;
      let totalProcessed = 0;
      let totalRegistered = 0;
      let totalErrors = 0;

      while (!done) {
        const response = await fetch(`${apiBase}/sync`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ runId, batchSize: 5 }),
        });
        const payload = (await response.json()) as {
          data: SyncBatchResult | null;
          error: string | null;
        };
        if (!response.ok || payload.error || !payload.data) {
          throw new Error(payload.error ?? "Sync batch failed.");
        }

        const batch = payload.data;
        runId = batch.runId;
        done = batch.done;
        totalProcessed += batch.processed;
        totalRegistered += batch.registered;
        totalErrors += batch.errors.length;
        setSyncProgress(
          `Processed ${totalProcessed} · registered ${totalRegistered} · errors ${totalErrors}${
            done ? " · complete" : "…"
          }`
        );

        if (batch.errors.length) {
          console.warn("[product-photos sync] batch errors", batch.errors);
        }
      }

      toast.success(
        `Sync complete. Processed ${totalProcessed}, registered ${totalRegistered}, errors ${totalErrors}.`
      );
      setSyncPreview(null);
      await loadPhotos();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Sync failed.");
    } finally {
      setSyncRunning(false);
    }
  }

  function renderMatchControls(photo: ProductPhoto, compact = false) {
    const alternatives = Array.isArray(photo.alternative_skus)
      ? (photo.alternative_skus as Array<{ sku?: string; name?: string }>)
      : [];

    if (photo.match_status !== "confirmed") {
      return (
        <div className={cn("space-y-1.5", compact && "min-w-[220px]")}>
          {alternatives.length > 0 ? (
            <p className="truncate text-[11px] text-[#9ca3af]" title={alternatives.map((a) => a.sku).filter(Boolean).join(", ")}>
              Alts:{" "}
              {alternatives
                .slice(0, 3)
                .map((alt) => alt.sku)
                .filter(Boolean)
                .join(", ")}
            </p>
          ) : null}
          <div className="flex flex-wrap items-center gap-1.5">
            <Input
              value={confirmSkuById[photo.id] ?? photo.suggested_sku ?? ""}
              onChange={(event) =>
                setConfirmSkuById((current) => ({
                  ...current,
                  [photo.id]: event.target.value,
                }))
              }
              placeholder="SKU"
              className="h-8 min-w-[120px] flex-1 border-[#2e2e5a] bg-white text-xs dark:bg-[#161616]"
            />
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="h-8 border-[#2e2e5a] text-xs"
              disabled={updatingId === photo.id}
              onClick={() => void handleConfirmMatch(photo)}
            >
              Confirm
            </Button>
          </div>
        </div>
      );
    }

    return (
      <div className="flex flex-wrap gap-1">
        {(["primary", "alternate", "detail"] as const).map((role) => (
          <Button
            key={role}
            type="button"
            size="sm"
            variant={photo.role === role ? "default" : "outline"}
            className={cn(
              "h-7 text-[11px]",
              photo.role !== role && "border-[#2e2e5a]"
            )}
            disabled={updatingId === photo.id}
            onClick={() => void handleSetRole(photo, role)}
          >
            {role}
          </Button>
        ))}
      </div>
    );
  }

  const filterChips: Array<{
    key: MatchFilter;
    label: string;
    count: number;
  }> = [
    {
      key: "overstock_priority",
      label: "Overstock priority",
      count: statusCounts.overstockPriority,
    },
    { key: "all", label: "All", count: statusCounts.total },
    { key: "suggested", label: "Suggested", count: statusCounts.suggested },
    { key: "ambiguous", label: "Ambiguous", count: statusCounts.ambiguous },
    { key: "unmatched", label: "Unmatched", count: statusCounts.unmatched },
    { key: "confirmed", label: "Confirmed", count: statusCounts.confirmed },
  ];

  return (
    <div className="space-y-4">
      <p className="text-sm text-[#6b7280] dark:text-slate-400">
        Manage inventory-linked product photographs for AI visual references.
        Only confirmed, active photos are included in weekly ideation.
      </p>

      <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
        <div className="relative min-w-[200px] flex-1">
          <Search className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-[#9ca3af]" />
          <Input
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Search SKU, name, filename…"
            className="border-[#2e2e5a] bg-white pl-8 dark:bg-[#161616]"
          />
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex rounded-md border border-[#E5E7EB] dark:border-[#2a2a2a]">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className={cn(
                "h-9 rounded-none rounded-l-md px-3",
                viewMode === "grid" && "bg-[#f1f5f9] dark:bg-[#1f1f1f]"
              )}
              onClick={() => setViewMode("grid")}
            >
              <LayoutGrid className="mr-1.5 h-4 w-4" />
              Grid
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className={cn(
                "h-9 rounded-none rounded-r-md px-3",
                viewMode === "table" && "bg-[#f1f5f9] dark:bg-[#1f1f1f]"
              )}
              onClick={() => setViewMode("table")}
            >
              <List className="mr-1.5 h-4 w-4" />
              Table
            </Button>
          </div>
          <Button
            type="button"
            variant="outline"
            className="border-[#2e2e5a]"
            disabled={syncLoading || syncRunning}
            onClick={() => void handleSyncPreview()}
          >
            {syncLoading ? (
              <Loader2 className="mr-2 h-4 w-4 animate-spin" />
            ) : (
              <RefreshCw className="mr-2 h-4 w-4" />
            )}
            Sync preview
          </Button>
          <Button
            type="button"
            variant="outline"
            className="border-[#2e2e5a]"
            disabled={adding}
            onClick={() => bulkInputRef.current?.click()}
          >
            Bulk upload
          </Button>
          <input
            ref={bulkInputRef}
            type="file"
            accept={ACCEPTED_TYPES.join(",")}
            multiple
            className="hidden"
            onChange={(event) => void handleBulkUpload(event.target.files)}
          />
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <span className="text-sm font-medium text-slate-800 dark:text-slate-100">
          {statusCounts.total} images
        </span>
        <span className="text-xs text-[#9ca3af]">·</span>
        {filterChips.map((chip) => (
          <button
            key={chip.key}
            type="button"
            onClick={() => setMatchFilter(chip.key)}
            className={cn(
              "rounded-md border px-2.5 py-1 text-xs transition-colors",
              matchFilter === chip.key
                ? "border-tbc-red bg-tbc-red/10 text-tbc-red"
                : "border-[#E5E7EB] text-[#6b7280] hover:border-[#2e2e5a] dark:border-[#2a2a2a] dark:text-slate-400"
            )}
          >
            {chip.label}{" "}
            <span className="font-semibold tabular-nums">{chip.count}</span>
          </button>
        ))}
        {statusCounts.error > 0 ? (
          <span className="text-xs text-amber-600">
            Errors {statusCounts.error}
          </span>
        ) : null}
      </div>

      {syncPreview ? (
        <div className="space-y-3 rounded-lg border border-[#E5E7EB] bg-[#f8fafc] p-4 dark:border-[#2a2a2a] dark:bg-[#0a0a0a]">
          <p className="text-sm text-slate-800 dark:text-slate-100">
            Storage sync preview: {syncPreview.discovered} discovered ·{" "}
            {syncPreview.registered} registered · {syncPreview.unregistered}{" "}
            new · suggested {syncPreview.summary.suggested} / ambiguous{" "}
            {syncPreview.summary.ambiguous} / unmatched{" "}
            {syncPreview.summary.unmatched}
          </p>
          <div className="max-h-40 overflow-auto text-xs text-[#6b7280] dark:text-slate-400">
            {syncPreview.items.slice(0, 40).map((item) => (
              <div key={item.path} className="border-b border-[#E5E7EB] py-1 dark:border-[#2a2a2a]">
                {item.filename} · {item.matchStatus}
                {item.suggestedSku ? ` · ${item.suggestedSku}` : ""}
                {item.alreadyRegistered ? " · registered" : ""}
              </div>
            ))}
          </div>
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              className="bg-tbc-red hover:bg-tbc-red-hover"
              disabled={syncRunning || syncPreview.unregistered === 0}
              onClick={() => void handleSyncRun()}
            >
              {syncRunning ? (
                <>
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                  Syncing…
                </>
              ) : (
                "Confirm & sync from Storage"
              )}
            </Button>
            <Button
              type="button"
              variant="ghost"
              disabled={syncRunning}
              onClick={() => setSyncPreview(null)}
            >
              Dismiss
            </Button>
          </div>
          {syncProgress ? (
            <p className="text-xs text-[#6b7280] dark:text-slate-400">
              {syncProgress}
            </p>
          ) : null}
        </div>
      ) : null}

      {loading ? (
        <div className="flex items-center gap-2 py-8 text-sm text-[#6b7280] dark:text-slate-400">
          <Loader2 className="h-4 w-4 animate-spin" />
          Loading product library...
        </div>
      ) : filteredPhotos.length === 0 && photos.length === 0 && !showAddForm ? (
        <div className="rounded-lg border border-dashed border-[#E5E7EB] bg-[#f8fafc] px-6 py-10 text-center dark:border-[#2a2a2a] dark:bg-[#0a0a0a]">
          <ImageIcon className="mx-auto mb-3 h-8 w-8 text-slate-600" />
          <p className="text-sm text-[#6b7280] dark:text-slate-400">
            No product photos yet. Sync from Storage or upload new photos.
          </p>
          <Button
            type="button"
            variant="outline"
            className="mt-4 border-[#2e2e5a]"
            onClick={() => setShowAddForm(true)}
          >
            <Plus className="mr-2 h-4 w-4" />
            Add product photo
          </Button>
        </div>
      ) : (
        <>
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[#6b7280] dark:text-slate-400">
            <span>
              Showing {pagedPhotos.length} of {filteredPhotos.length}
              {matchFilter !== "all" ? ` · filter: ${matchFilter}` : ""}
            </span>
            <label className="flex items-center gap-2">
              Per page
              <select
                value={String(pageSize)}
                onChange={(event) => {
                  const value = event.target.value;
                  setPageSize(
                    value === "all" ? "all" : (Number(value) as 24 | 48)
                  );
                }}
                className="h-8 rounded-md border border-[#2e2e5a] bg-white px-2 text-xs dark:bg-[#161616]"
              >
                <option value="24">24</option>
                <option value="48">48</option>
                <option value="all">All</option>
              </select>
            </label>
          </div>

          {filteredPhotos.length === 0 && photos.length > 0 ? (
            <p className="text-sm text-[#6b7280] dark:text-slate-400">
              No photos match the current search or filter.
            </p>
          ) : null}

          {pagedPhotos.length > 0 && viewMode === "grid" ? (
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6">
              {pagedPhotos.map((photo) => {
                const preferOriginal = showOriginalById[photo.id] === true;
                return (
                  <div
                    key={photo.id}
                    className="overflow-hidden rounded-lg border border-[#E5E7EB] bg-[#f8fafc] dark:border-[#2a2a2a] dark:bg-[#0a0a0a]"
                  >
                    <div className="flex h-[170px] items-center justify-center bg-white dark:bg-[#1f1f1f]">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src={
                          preferOriginal
                            ? previewSrc(photo, true)
                            : thumbSrc(photo)
                        }
                        alt={photo.name}
                        className="max-h-full max-w-full object-contain"
                      />
                    </div>
                    <div className="space-y-1.5 p-2.5">
                      <div className="flex items-start justify-between gap-1">
                        <div className="min-w-0 flex-1">
                          <p
                            className="truncate text-sm font-medium text-slate-900 dark:text-slate-100"
                            title={photo.name}
                          >
                            {photo.name}
                          </p>
                          <p
                            className="truncate text-[11px] text-[#9ca3af]"
                            title={photo.original_filename ?? undefined}
                          >
                            {photo.original_filename || "No filename"}
                          </p>
                        </div>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          className="h-7 w-7 shrink-0 text-[#6b7280] hover:text-red-400"
                          disabled={deletingId === photo.id}
                          onClick={() => void handleDelete(photo.id)}
                        >
                          {deletingId === photo.id ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <Trash2 className="h-3.5 w-3.5" />
                          )}
                        </Button>
                      </div>

                      <p className="truncate text-xs font-medium text-slate-700 dark:text-slate-200">
                        {skuLabel(photo)}
                      </p>

                      {photo.overstock ? (
                        <div className="space-y-1 rounded-md border border-amber-200 bg-amber-50/70 p-1.5 text-[11px] dark:border-amber-900/50 dark:bg-amber-950/30">
                          {photo.overstock.uatCandidateLabel ? (
                            <span className="inline-block rounded bg-[#CC2B2B] px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-white">
                              {photo.overstock.uatCandidateLabel}
                            </span>
                          ) : null}
                          <p
                            className="truncate font-medium text-slate-800 dark:text-slate-100"
                            title={photo.overstock.inventoryDescription}
                          >
                            {photo.overstock.inventoryDescription}
                          </p>
                          <div className="flex flex-wrap gap-x-2 gap-y-0.5 text-[10px] text-slate-600 tabular-nums dark:text-slate-300">
                            <span>
                              Stock:{" "}
                              <strong>
                                {Math.round(
                                  photo.overstock.quantityAvailable
                                ).toLocaleString()}
                              </strong>
                            </span>
                            <span>
                              MoC:{" "}
                              <strong>
                                {photo.overstock.monthsOfCover.toFixed(1)}m
                              </strong>
                            </span>
                            {photo.overstock.opportunityScore != null ? (
                              <span>
                                Score:{" "}
                                <strong>
                                  {photo.overstock.opportunityScore}/100
                                </strong>
                              </span>
                            ) : null}
                          </div>
                        </div>
                      ) : null}

                      <div className="flex flex-wrap gap-1">
                        <span
                          className={cn(
                            "rounded px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide",
                            matchBadgeClass(photo.match_status)
                          )}
                        >
                          {photo.match_status}
                        </span>
                        {photo.match_confidence ? (
                          <span className="rounded bg-indigo-100 px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide text-indigo-800 dark:bg-indigo-950 dark:text-indigo-300">
                            {photo.match_confidence} conf
                          </span>
                        ) : null}
                        <span
                          className={cn(
                            "rounded px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide",
                            photo.active
                              ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300"
                              : "bg-slate-200 text-slate-700 dark:bg-slate-800 dark:text-slate-300"
                          )}
                        >
                          {photo.active ? "Active" : "Inactive"}
                        </span>
                        {photo.role === "primary" ? (
                          <span className="rounded bg-[#f1f5f9] px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide text-slate-600 dark:bg-[#1f1f1f] dark:text-slate-300">
                            Primary
                          </span>
                        ) : null}
                      </div>

                      {renderMatchControls(photo)}

                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 pt-0.5">
                        <label className="flex cursor-pointer items-center gap-1.5 text-[11px] text-[#6b7280] dark:text-slate-400">
                          <input
                            type="checkbox"
                            checked={photo.active}
                            disabled={updatingId === photo.id}
                            onChange={() => void handleToggleActive(photo)}
                            className="rounded border-[#2e2e5a]"
                          />
                          Ideation
                        </label>
                        <button
                          type="button"
                          className="text-[11px] text-[#9ca3af] underline"
                          onClick={() =>
                            setShowOriginalById((current) => ({
                              ...current,
                              [photo.id]: !preferOriginal,
                            }))
                          }
                        >
                          {preferOriginal ? "Optimized" : "Original"}
                        </button>
                        {photo.processing_status === "error" ? (
                          <button
                            type="button"
                            className="text-[11px] text-amber-600 underline"
                            disabled={updatingId === photo.id}
                            onClick={() => void handleRetryProcess(photo)}
                          >
                            Retry
                          </button>
                        ) : null}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          ) : null}

          {pagedPhotos.length > 0 && viewMode === "table" ? (
            <div className="overflow-x-auto rounded-lg border border-[#E5E7EB] dark:border-[#2a2a2a]">
              <table className="min-w-full text-left text-sm">
                <thead className="bg-[#f8fafc] text-xs uppercase tracking-wide text-[#6b7280] dark:bg-[#0a0a0a] dark:text-slate-400">
                  <tr>
                    <th className="px-3 py-2 font-medium">Photo</th>
                    <th className="px-3 py-2 font-medium">Product</th>
                    <th className="px-3 py-2 font-medium">Filename</th>
                    <th className="px-3 py-2 font-medium">SKU / match</th>
                    <th className="px-3 py-2 font-medium">Status</th>
                    <th className="px-3 py-2 font-medium">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {pagedPhotos.map((photo) => {
                    const preferOriginal =
                      showOriginalById[photo.id] === true;
                    return (
                      <tr
                        key={photo.id}
                        className="border-t border-[#E5E7EB] align-top dark:border-[#2a2a2a]"
                      >
                        <td className="px-3 py-2">
                          <div className="flex h-16 w-16 items-center justify-center overflow-hidden rounded border border-[#E5E7EB] bg-white dark:border-[#2a2a2a] dark:bg-[#1f1f1f]">
                            {/* eslint-disable-next-line @next/next/no-img-element */}
                            <img
                              src={
                                preferOriginal
                                  ? previewSrc(photo, true)
                                  : thumbSrc(photo)
                              }
                              alt={photo.name}
                              className="max-h-full max-w-full object-contain"
                            />
                          </div>
                        </td>
                        <td className="px-3 py-2">
                          <p className="font-medium text-slate-900 dark:text-slate-100">
                            {photo.name}
                          </p>
                          <p className="text-[11px] text-[#9ca3af]">
                            {photo.role}
                          </p>
                        </td>
                        <td className="max-w-[220px] px-3 py-2">
                          <p
                            className="truncate text-xs text-[#6b7280] dark:text-slate-400"
                            title={photo.original_filename ?? undefined}
                          >
                            {photo.original_filename || "—"}
                          </p>
                        </td>
                        <td className="px-3 py-2">
                          <p className="mb-1 text-xs font-medium text-slate-800 dark:text-slate-200">
                            {skuLabel(photo)}
                          </p>
                          {renderMatchControls(photo, true)}
                        </td>
                        <td className="px-3 py-2">
                          <div className="flex flex-col gap-1">
                            <span
                              className={cn(
                                "w-fit rounded px-1.5 py-0.5 text-[10px] font-medium uppercase",
                                matchBadgeClass(photo.match_status)
                              )}
                            >
                              {photo.match_status}
                            </span>
                            <span
                              className={cn(
                                "w-fit rounded px-1.5 py-0.5 text-[10px] font-medium uppercase",
                                photo.active
                                  ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300"
                                  : "bg-slate-200 text-slate-700 dark:bg-slate-800 dark:text-slate-300"
                              )}
                            >
                              {photo.active ? "Active" : "Inactive"}
                            </span>
                          </div>
                        </td>
                        <td className="px-3 py-2">
                          <div className="flex flex-col gap-1.5">
                            <label className="flex cursor-pointer items-center gap-1.5 text-xs text-[#6b7280] dark:text-slate-400">
                              <input
                                type="checkbox"
                                checked={photo.active}
                                disabled={updatingId === photo.id}
                                onChange={() => void handleToggleActive(photo)}
                                className="rounded border-[#2e2e5a]"
                              />
                              Active
                            </label>
                            <button
                              type="button"
                              className="text-left text-[11px] text-[#9ca3af] underline"
                              onClick={() =>
                                setShowOriginalById((current) => ({
                                  ...current,
                                  [photo.id]: !preferOriginal,
                                }))
                              }
                            >
                              {preferOriginal
                                ? "Show optimized"
                                : "Show original"}
                            </button>
                            {photo.processing_status === "error" ? (
                              <button
                                type="button"
                                className="text-left text-[11px] text-amber-600 underline"
                                disabled={updatingId === photo.id}
                                onClick={() => void handleRetryProcess(photo)}
                              >
                                Retry processing
                              </button>
                            ) : null}
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              className="h-7 justify-start px-0 text-xs text-[#6b7280] hover:text-red-400"
                              disabled={deletingId === photo.id}
                              onClick={() => void handleDelete(photo.id)}
                            >
                              {deletingId === photo.id ? (
                                <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" />
                              ) : (
                                <Trash2 className="mr-1 h-3.5 w-3.5" />
                              )}
                              Remove
                            </Button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          ) : null}

          {pageSize !== "all" && totalPages > 1 ? (
            <div className="flex flex-wrap items-center justify-center gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="border-[#2e2e5a]"
                disabled={page <= 1}
                onClick={() => setPage((current) => Math.max(1, current - 1))}
              >
                Previous
              </Button>
              <span className="text-xs text-[#6b7280] dark:text-slate-400">
                Page {page} of {totalPages}
              </span>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="border-[#2e2e5a]"
                disabled={page >= totalPages}
                onClick={() =>
                  setPage((current) => Math.min(totalPages, current + 1))
                }
              >
                Next
              </Button>
            </div>
          ) : null}

          {!showAddForm ? (
            <Button
              type="button"
              variant="outline"
              className="border-[#2e2e5a]"
              onClick={() => setShowAddForm(true)}
            >
              <Plus className="mr-2 h-4 w-4" />
              Add product photo
            </Button>
          ) : null}
        </>
      )}

      {showAddForm ? (
        <div className="space-y-4 rounded-lg border border-[#E5E7EB] bg-[#f8fafc] p-4 dark:border-[#2a2a2a] dark:bg-[#0a0a0a]">
          <div className="space-y-2">
            <Label htmlFor="product-name">Product name</Label>
            <Input
              id="product-name"
              value={newName}
              onChange={(event) => setNewName(event.target.value)}
              placeholder="e.g. 75D23L Battery"
              className="border-[#2e2e5a] bg-white dark:bg-[#161616]"
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="product-description">Description (optional)</Label>
            <Textarea
              id="product-description"
              value={newDescription}
              onChange={(event) => setNewDescription(event.target.value)}
              placeholder="Brief description for the AI ideation prompt"
              className="min-h-[80px] border-[#2e2e5a] bg-white dark:bg-[#161616]"
            />
          </div>
          <div className="space-y-2">
            <Label>Photo</Label>
            <div
              className="flex min-h-[140px] cursor-pointer flex-col items-center justify-center rounded-lg border-2 border-dashed border-[#2e2e5a] bg-white p-4 dark:bg-[#161616]"
              onClick={() => fileInputRef.current?.click()}
            >
              <input
                ref={fileInputRef}
                type="file"
                accept={ACCEPTED_TYPES.join(",")}
                className="hidden"
                onChange={(event) => handleFileSelect(event.target.files?.[0])}
              />
              {pendingPreview ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={pendingPreview}
                  alt="Preview"
                  className="max-h-32 rounded object-contain"
                />
              ) : (
                <>
                  <ImageIcon className="mb-2 h-6 w-6 text-[#9ca3af] dark:text-slate-500" />
                  <p className="text-sm text-[#6b7280] dark:text-slate-400">
                    Click to upload PNG, JPG, or WEBP (max {MAX_SIZE_MB}MB)
                  </p>
                </>
              )}
            </div>
          </div>
          <div className="flex justify-end gap-2">
            <Button
              type="button"
              variant="ghost"
              onClick={resetAddForm}
              disabled={adding}
            >
              Cancel
            </Button>
            <Button
              type="button"
              className="bg-tbc-red hover:bg-tbc-red-hover"
              disabled={adding}
              onClick={() => void handleAddPhoto()}
            >
              {adding ? (
                <>
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                  Uploading...
                </>
              ) : (
                "Save product photo"
              )}
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
