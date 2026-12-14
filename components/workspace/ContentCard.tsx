"use client";

import Link from "next/link";
import { format } from "date-fns";
import {
  AlertTriangle,
  Camera,
  ChevronDown,
  ChevronUp,
  Film,
  Globe,
  Image as ImageIcon,
  Images,
  Link2,
  MoreHorizontal,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { getPostMedia, PostMedia } from "@/components/workspace/PostMedia";
import { WorkspaceStatusBadge } from "@/components/workspace/WorkspaceStatusBadge";
import { Button } from "@/components/ui/button";
import type { WorkspaceCapabilities } from "@/lib/content/capabilities";
import { DEFAULT_WORKSPACE_CAPABILITIES } from "@/lib/content/capabilities";
import { planWorkspaceRecovery } from "@/lib/content/recovery";
import {
  deriveContentUxStatus,
  type ContentUxStatus,
} from "@/lib/content/status";
import { getUserFacingErrorSummary } from "@/lib/content/user-errors";
import {
  WORKSPACE_ACTION_LABELS,
  getAvailableActions,
  getNextActionLabel,
  getPostHeadline,
  getPrimaryDate,
  isWorkspaceUatPost,
  postHasCreativeMedia,
  type WorkspaceActionKey,
  type WorkspaceViewMode,
} from "@/lib/content/workspace";
import { stripInternalUatMarkers } from "@/lib/live-uat/isolation";
import {
  stripTechnicalResolveWarnings,
  type PostPhotoReadiness,
} from "@/lib/products/photo-readiness";
import type { Post } from "@/lib/supabase/types";

export type WorkspaceProductPhotoSummary = {
  id: string;
  name: string;
  sku: string | null;
  url: string | null;
};

export type WorkspacePromotionSummary = {
  id: string;
  title: string;
  isUat: boolean;
  approvedSellingPrice: number | null;
  currency: string;
};

const QUICK_ACTIONS: WorkspaceActionKey[] = [
  "approve_idea",
  "approve_creative",
  "authorize_publication",
  "retry",
  "resume_production",
  "archive",
];

const EXCEPTION_STATUSES = new Set<ContentUxStatus>([
  "needs_attention",
  "changes_requested",
  "generating",
  "waiting",
]);

type ContentCardProps = {
  post: Post;
  layout: WorkspaceViewMode | "compact";
  sectionStatus?: ContentUxStatus;
  canAuthorize: boolean;
  capabilities?: WorkspaceCapabilities;
  productPhoto?: WorkspaceProductPhotoSummary | null;
  photoReadiness?: PostPhotoReadiness | null;
  promotion?: WorkspacePromotionSummary | null;
  busy: boolean;
  onOpen: (post: Post, options?: { openFeedback?: boolean }) => void;
  onAction: (post: Post, action: WorkspaceActionKey) => void;
  onLinkPhoto?: (post: Post, photoId?: string) => void;
};

function formatCardDate(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? "—" : format(date, "MMM d");
}

function formatFormatLabel(contentType: string): string {
  const normalized = contentType.trim().toLowerCase();
  if (normalized === "carousel") return "Carousel";
  if (normalized === "video") return "Video";
  return "Image";
}

function formatStyleLabel(style: string | null | undefined): string | null {
  if (!style) return null;
  const cleaned = style.replaceAll("_", " ").trim();
  if (!cleaned) return null;
  return cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
}

function formatCategoryLabel(category: string | null | undefined): string | null {
  if (!category) return null;
  const cleaned = category.replaceAll("_", " ").trim();
  if (!cleaned) return null;
  return cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
}

function PlatformIcon({ platform }: { platform: string }) {
  const key = platform.trim().toLowerCase();
  if (key === "instagram") {
    return (
      <svg
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        className="h-3.5 w-3.5 shrink-0"
        aria-hidden
      >
        <rect width="20" height="20" x="2" y="2" rx="5" ry="5" />
        <path d="M16 11.37A4 4 0 1 1 12.63 8 4 4 0 0 1 16 11.37z" />
        <line x1="17.5" x2="17.51" y1="6.5" y2="6.5" />
      </svg>
    );
  }
  if (key === "facebook") {
    return (
      <svg
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        className="h-3.5 w-3.5 shrink-0"
        aria-hidden
      >
        <path d="M18 2h-3a5 5 0 0 0-5 5v3H7v4h3v8h4v-8h3l1-4h-4V7a1 1 0 0 1 1-1h3z" />
      </svg>
    );
  }
  if (key === "linkedin") {
    return (
      <svg
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        className="h-3.5 w-3.5 shrink-0"
        aria-hidden
      >
        <path d="M16 8a6 6 0 0 1 6 6v7h-4v-7a2 2 0 0 0-2-2 2 2 0 0 0-2 2v7h-4v-7a6 6 0 0 1 6-6z" />
        <rect width="4" height="12" x="2" y="9" />
        <circle cx="4" cy="4" r="2" />
      </svg>
    );
  }
  return <Globe className="h-3.5 w-3.5 shrink-0" aria-hidden />;
}

function FormatIcon({ contentType }: { contentType: string }) {
  const key = contentType.trim().toLowerCase();
  if (key === "video") return <Film className="h-3.5 w-3.5 shrink-0" aria-hidden />;
  if (key === "carousel") {
    return <Images className="h-3.5 w-3.5 shrink-0" aria-hidden />;
  }
  return <ImageIcon className="h-3.5 w-3.5 shrink-0" aria-hidden />;
}

function contextualFallbackLabel(
  post: Post,
  canAuthorize: boolean,
  capabilities: WorkspaceCapabilities
): string {
  const next = getNextActionLabel(post, { canAuthorize, capabilities });
  if (next) return next;
  const status = deriveContentUxStatus(post).status;
  if (status === "rejected") return "View history";
  if (status === "published") return "View published";
  if (status === "archived") return "View archived";
  return "Review";
}

export function getPostCommercialInfo(
  post: Post,
  promotion?: WorkspacePromotionSummary | null
) {
  const ext = post as Post & {
    overstock_sku?: string | null;
    overstock_selection_id?: string | null;
    overstock_inventory_snapshot?: Record<string, unknown> | null;
    overstock_strategy?: Record<string, unknown> | null;
    promotion_id?: string | null;
    advertised_price?: number | string | null;
    creative_brief?: Record<string, unknown> | null;
  };
  const isOverstock = Boolean(
    ext.overstock_sku ||
      ext.overstock_selection_id ||
      post.overstock_recommendation_id
  );
  const hasPromotion = Boolean(
    ext.promotion_id || ext.advertised_price != null || promotion
  );

  const snap = ext.overstock_inventory_snapshot ?? null;
  const productName =
    snap && typeof snap.product_name === "string" ? snap.product_name : null;
  const quantityAvailable =
    snap && snap.quantity_available != null && Number.isFinite(Number(snap.quantity_available))
      ? Number(snap.quantity_available)
      : null;
  let monthsOfCover: number | null =
    snap && snap.months_of_cover != null && Number.isFinite(Number(snap.months_of_cover))
      ? Number(snap.months_of_cover)
      : null;
  if (
    monthsOfCover == null &&
    quantityAvailable != null &&
    snap &&
    snap.annual_demand_units != null
  ) {
    const annual = Number(snap.annual_demand_units);
    if (Number.isFinite(annual) && annual > 0) {
      monthsOfCover = quantityAvailable / (annual / 12);
    }
  }

  const strategy = ext.overstock_strategy ?? null;
  const campaignAngle =
    strategy && typeof strategy.campaign_angle === "string"
      ? strategy.campaign_angle
      : null;
  const targetAudience =
    strategy && typeof strategy.target_audience === "string"
      ? strategy.target_audience
      : null;

  const brief = ext.creative_brief ?? null;
  const briefHeadline =
    brief && typeof brief.headline === "string" && brief.headline.trim().length > 0
      ? brief.headline.trim()
      : null;
  const briefStyle =
    brief && typeof brief.creative_style === "string"
      ? formatStyleLabel(brief.creative_style)
      : null;

  const advertisedPrice =
    ext.advertised_price != null && Number.isFinite(Number(ext.advertised_price))
      ? Number(ext.advertised_price)
      : promotion?.approvedSellingPrice ?? null;

  const isUatOffer = Boolean(
    promotion?.isUat || (hasPromotion && isWorkspaceUatPost(post))
  );

  return {
    isOverstock,
    hasPromotion,
    sku: ext.overstock_sku ?? null,
    productName,
    quantityAvailable,
    monthsOfCover,
    campaignAngle,
    targetAudience,
    briefHeadline,
    briefStyle,
    advertisedPrice,
    currency: promotion?.currency ?? "JMD",
    promotionTitle: promotion?.title ?? null,
    isUatOffer,
  };
}

function CommercialTag({
  isOverstock,
  hasPromotion,
}: {
  isOverstock: boolean;
  hasPromotion: boolean;
}) {
  if (!isOverstock && !hasPromotion) return null;
  const label =
    isOverstock && hasPromotion
      ? "Overstock + Promotion"
      : isOverstock
        ? "Overstock"
        : "Promotion";
  return (
    <span className="inline-flex items-center rounded-md bg-muted px-2 py-0.5 text-xs font-medium text-muted-foreground">
      {label}
    </span>
  );
}

function CardKebabMenu({
  post,
  canRequestChanges,
  canArchive,
  busy,
  onOpen,
  onAction,
}: {
  post: Post;
  canRequestChanges: boolean;
  canArchive: boolean;
  busy: boolean;
  onOpen: (post: Post, options?: { openFeedback?: boolean }) => void;
  onAction: (post: Post, action: WorkspaceActionKey) => void;
}) {
  const [open, setOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    function handleOutside(event: MouseEvent) {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    }
    function handleKey(event: KeyboardEvent) {
      if (event.key === "Escape") setOpen(false);
    }
    document.addEventListener("mousedown", handleOutside);
    document.addEventListener("keydown", handleKey);
    return () => {
      document.removeEventListener("mousedown", handleOutside);
      document.removeEventListener("keydown", handleKey);
    };
  }, [open]);

  return (
    <div ref={menuRef} className="relative shrink-0">
      <button
        type="button"
        aria-label="More actions"
        aria-haspopup="menu"
        aria-expanded={open}
        disabled={busy}
        onClick={(event) => {
          event.stopPropagation();
          setOpen((prev) => !prev);
        }}
        className="flex h-8 w-8 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <MoreHorizontal className="h-4 w-4" aria-hidden />
      </button>

      {open ? (
        <div
          role="menu"
          className="absolute right-0 top-full z-40 mt-1 w-44 rounded-lg border border-border-subtle bg-popover p-1 text-popover-foreground shadow-md"
        >
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setOpen(false);
              onOpen(post);
            }}
            className="flex w-full items-center rounded-md px-2.5 py-1.5 text-left text-xs text-foreground transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            Open details
          </button>
          {getAvailableActions(post, { canAuthorize: false }).includes("edit_creative") ? (
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                setOpen(false);
                onAction(post, "edit_creative");
              }}
              className="flex w-full items-center rounded-md px-2.5 py-1.5 text-left text-xs text-foreground transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              Edit in Creative Center
            </button>
          ) : null}
          {canRequestChanges ? (
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                setOpen(false);
                onOpen(post, { openFeedback: true });
              }}
              className="flex w-full items-center rounded-md px-2.5 py-1.5 text-left text-xs text-foreground transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              Request changes
            </button>
          ) : null}
          {canArchive ? (
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                setOpen(false);
                onAction(post, "archive");
              }}
              className="flex w-full items-center rounded-md px-2.5 py-1.5 text-left text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              Archive
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

export function ContentCard({
  post,
  layout,
  sectionStatus,
  canAuthorize,
  capabilities = DEFAULT_WORKSPACE_CAPABILITIES,
  productPhoto,
  photoReadiness,
  promotion,
  busy,
  onOpen,
  onAction,
  onLinkPhoto,
}: ContentCardProps) {
  const [expanded, setExpanded] = useState(false);

  const status = deriveContentUxStatus(post);
  const info = getPostCommercialInfo(post, promotion);
  const fullConcept = stripTechnicalResolveWarnings(
    stripInternalUatMarkers(post.concept ?? "")
  ).trim();
  const conceptTitle = info.briefHeadline ?? getPostHeadline(post, 96);
  const gridTitle = info.briefHeadline ?? getPostHeadline(post, 72);
  const primaryDate = getPrimaryDate(post);
  const recovery = planWorkspaceRecovery(post, capabilities);
  const actions = getAvailableActions(post, { canAuthorize, capabilities });
  const primaryAction = actions.find(
    (action) =>
      action !== "request_changes" &&
      action !== "reject_idea" &&
      action !== "archive"
  );
  const approveIdeaBlockedByPhoto =
    primaryAction === "approve_idea" && Boolean(photoReadiness?.blocksProduction);
  const canRequestChanges = actions.includes("request_changes");
  const canArchive = actions.includes("archive");
  const userError = getUserFacingErrorSummary(post, capabilities);
  const hasMedia = postHasCreativeMedia(post);
  const isCompact = layout === "compact" || layout === "list" || !hasMedia;
  const isGrid = layout === "grid" && hasMedia;

  const offerHeld =
    (post as Post & { offer_validation_status?: string | null })
      .offer_validation_status === "held";

  const showExceptionBadge =
    EXCEPTION_STATUSES.has(status.status) ||
    offerHeld ||
    (sectionStatus !== undefined && sectionStatus !== status.status);

  const primaryActionLabel =
    primaryAction && QUICK_ACTIONS.includes(primaryAction)
      ? (primaryAction === "retry" || primaryAction === "resume_production") &&
        recovery.label
        ? recovery.label
        : WORKSPACE_ACTION_LABELS[primaryAction]
      : null;

  const shortApproveLabel =
    primaryAction === "approve_creative"
      ? "Approve"
      : primaryAction === "approve_idea"
        ? "Approve idea"
        : primaryActionLabel;

  const categoryLabel = formatCategoryLabel(post.content_category);
  const isLongConcept = fullConcept.length > 220;

  // Structured concept review card (Ideas & list rows without artwork)
  if (isCompact && !isGrid) {
    const skuDisplay = info.sku ?? productPhoto?.sku ?? null;
    const productNameDisplay = info.productName ?? productPhoto?.name ?? null;
    const inventoryFacts: string[] = [];
    if (skuDisplay) inventoryFacts.push(`SKU: ${skuDisplay}`);
    if (productNameDisplay && !conceptTitle.includes(productNameDisplay)) {
      inventoryFacts.push(productNameDisplay);
    }
    if (info.quantityAvailable != null) {
      inventoryFacts.push(
        `${Math.round(info.quantityAvailable).toLocaleString()} available`
      );
    }
    if (info.monthsOfCover != null) {
      inventoryFacts.push(`${info.monthsOfCover.toFixed(1)} months cover`);
    }

    return (
      <article className="surface-card group flex flex-col gap-3.5 p-4 transition-all duration-150 hover:border-foreground/20 hover:shadow-sm sm:flex-row sm:items-start sm:gap-4">
        {productPhoto?.url ? (
          <button
            type="button"
            onClick={() => onOpen(post)}
            aria-label={`Inspect ${productNameDisplay ?? conceptTitle}`}
            className="h-16 w-16 shrink-0 overflow-hidden rounded-lg border border-border-subtle bg-muted/40 p-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={productPhoto.url}
              alt={productNameDisplay ?? "Featured product"}
              className="h-full w-full object-contain"
              loading="lazy"
            />
          </button>
        ) : null}

        <div className="min-w-0 flex-1 space-y-1.5">
          {/* Header metadata */}
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
            {showExceptionBadge ? <WorkspaceStatusBadge view={status} /> : null}
            {offerHeld ? (
              <span className="inline-flex items-center gap-1 rounded-md bg-amber-500/15 px-1.5 py-0.5 text-xs font-medium text-amber-800 dark:text-amber-300">
                <AlertTriangle className="h-3 w-3" aria-hidden />
                On hold
              </span>
            ) : null}
            <span className="inline-flex items-center gap-1 text-foreground/80">
              <PlatformIcon platform={post.platform} />
              <span>{post.platform}</span>
            </span>
            <span aria-hidden>·</span>
            <span className="inline-flex items-center gap-1">
              <FormatIcon contentType={post.content_type} />
              <span>{formatFormatLabel(post.content_type)}</span>
            </span>
            {categoryLabel ? (
              <>
                <span aria-hidden>·</span>
                <span>{categoryLabel}</span>
              </>
            ) : null}
            {info.briefStyle && info.briefStyle !== categoryLabel ? (
              <>
                <span aria-hidden>·</span>
                <span>{info.briefStyle}</span>
              </>
            ) : null}
            <CommercialTag
              isOverstock={info.isOverstock}
              hasPromotion={info.hasPromotion}
            />
          </div>

          {/* Concept title — full available width */}
          <button
            type="button"
            onClick={() => onOpen(post)}
            className="block w-full text-left focus-visible:outline-none focus-visible:underline"
          >
            <h3 className="text-base font-semibold leading-snug text-foreground">
              {conceptTitle}
            </h3>
          </button>

          {/* Concept summary — 2-3 lines across available width with inline expand */}
          {fullConcept ? (
            <div className="space-y-1">
              <p
                className={
                  expanded
                    ? "text-sm leading-relaxed text-muted-foreground"
                    : "line-clamp-3 text-sm leading-relaxed text-muted-foreground"
                }
              >
                {fullConcept}
              </p>
              {isLongConcept ? (
                <button
                  type="button"
                  onClick={() => setExpanded((prev) => !prev)}
                  className="inline-flex items-center gap-1 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:underline"
                >
                  {expanded ? (
                    <>
                      <span>Show less</span>
                      <ChevronUp className="h-3.5 w-3.5" aria-hidden />
                    </>
                  ) : (
                    <>
                      <span>Expand concept</span>
                      <ChevronDown className="h-3.5 w-3.5" aria-hidden />
                    </>
                  )}
                </button>
              ) : null}
            </div>
          ) : null}

          {/* Product, inventory, promotion & marketing context */}
          {inventoryFacts.length > 0 ||
          info.advertisedPrice != null ||
          info.campaignAngle ? (
            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 pt-1 text-xs text-muted-foreground">
              {inventoryFacts.length > 0 ? (
                <span className="font-medium text-foreground/85">
                  {inventoryFacts.join(" · ")}
                </span>
              ) : null}
              {info.advertisedPrice != null ? (
                <span className="inline-flex flex-wrap items-center gap-1.5">
                  <span className="font-medium text-foreground">
                    J${info.advertisedPrice.toLocaleString()}
                  </span>
                  {info.isUatOffer ? (
                    <span className="rounded-md bg-muted px-1.5 py-0.5 text-[11px] font-medium text-muted-foreground">
                      UAT test offer
                    </span>
                  ) : info.promotionTitle ? (
                    <span>{info.promotionTitle}</span>
                  ) : null}
                </span>
              ) : null}
              {info.campaignAngle ? (
                <span className="text-muted-foreground">
                  Angle: {info.campaignAngle}
                </span>
              ) : null}
            </div>
          ) : null}

          {photoReadiness && photoReadiness.status !== "ready" ? (
            <div
              className={
                photoReadiness.canLinkNow
                  ? "mt-2 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-emerald-300/70 bg-emerald-50/80 px-3 py-2 text-xs text-emerald-950 dark:border-emerald-800/70 dark:bg-emerald-950/35 dark:text-emerald-100"
                  : "mt-2 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-300/70 bg-amber-50/85 px-3 py-2 text-xs text-amber-950 dark:border-amber-800/70 dark:bg-amber-950/35 dark:text-amber-100"
              }
            >
              <div className="flex min-w-0 items-start gap-2">
                {photoReadiness.canLinkNow ? (
                  <Link2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-700 dark:text-emerald-400" aria-hidden />
                ) : (
                  <Camera className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-700 dark:text-amber-400" aria-hidden />
                )}
                <div className="min-w-0">
                  <span className="font-semibold">{photoReadiness.label}.</span>{" "}
                  <span className="opacity-90">{photoReadiness.message}</span>
                </div>
              </div>
              {photoReadiness.canLinkNow && onLinkPhoto ? (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  className="h-7 shrink-0 border-emerald-500/60 bg-white/90 text-xs text-emerald-950 hover:bg-white dark:bg-emerald-950/60 dark:text-emerald-100"
                  onClick={() =>
                    onLinkPhoto(post, photoReadiness.candidatePhotoId ?? undefined)
                  }
                >
                  {photoReadiness.actionLabel ?? "Link confirmed photo"}
                </Button>
              ) : photoReadiness.actionHref && photoReadiness.actionLabel ? (
                <Button
                  asChild
                  size="sm"
                  variant="outline"
                  className="h-7 shrink-0 border-amber-400/70 bg-white/90 text-xs text-amber-950 hover:bg-white dark:bg-amber-950/60 dark:text-amber-100"
                >
                  <Link href={photoReadiness.actionHref}>
                    {photoReadiness.actionLabel}
                  </Link>
                </Button>
              ) : null}
            </div>
          ) : null}

          {userError ? (
            <p className="pt-0.5 text-xs text-tbc-red">{userError}</p>
          ) : null}
        </div>

        {/* Right-aligned desktop actions, stacked cleanly on mobile */}
        <div className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-border-subtle pt-3 sm:flex-nowrap sm:border-t-0 sm:pt-0">
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="text-muted-foreground hover:text-foreground"
            onClick={() => onOpen(post)}
          >
            View concept
          </Button>
          {primaryAction && shortApproveLabel ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={busy || approveIdeaBlockedByPhoto}
              title={
                approveIdeaBlockedByPhoto && photoReadiness
                  ? `${photoReadiness.label}: ${photoReadiness.message}`
                  : undefined
              }
              className="text-foreground hover:border-foreground/20 hover:bg-muted"
              onClick={() =>
                primaryAction === "retry" && recovery.action === "edit_headline"
                  ? onOpen(post)
                  : onAction(post, primaryAction)
              }
            >
              {shortApproveLabel}
            </Button>
          ) : null}
          {actions.includes("edit_creative") ? (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={busy}
              className="text-muted-foreground hover:text-foreground"
              onClick={() => onAction(post, "edit_creative")}
            >
              Edit in Creative Center
            </Button>
          ) : null}
          {canRequestChanges ? (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={busy}
              className="text-muted-foreground hover:text-foreground"
              onClick={() => onOpen(post, { openFeedback: true })}
            >
              Request changes
            </Button>
          ) : null}
          <CardKebabMenu
            post={post}
            canRequestChanges={canRequestChanges}
            canArchive={canArchive}
            busy={busy}
            onOpen={onOpen}
            onAction={onAction}
          />
        </div>
      </article>
    );
  }

  const isPlayableVideo = getPostMedia(post).kind === "video";

  // Finished creative card (fixed 4:5 object-contain artwork preview; playable inline for video)
  return (
    <article className="surface-card group flex h-full flex-col overflow-hidden transition-all duration-150 hover:border-foreground/20 hover:shadow-md">
      {isPlayableVideo ? (
        <div className="relative aspect-[4/5] w-full shrink-0 overflow-hidden rounded-t-xl bg-black">
          <PostMedia post={post} fit="contain" />
          {showExceptionBadge || offerHeld ? (
            <div className="pointer-events-none absolute left-2.5 top-2.5 z-10 flex flex-wrap gap-1.5">
              {showExceptionBadge ? (
                <WorkspaceStatusBadge
                  view={status}
                  className="bg-bg-surface/95 shadow-sm backdrop-blur-sm"
                />
              ) : null}
              {offerHeld ? (
                <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/90 px-2 py-0.5 text-[11px] font-medium text-white shadow-sm">
                  <AlertTriangle className="h-3 w-3" aria-hidden />
                  On hold
                </span>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : (
        <button
          type="button"
          onClick={() => onOpen(post)}
          aria-label={`Review ${gridTitle}`}
          className="relative aspect-[4/5] w-full shrink-0 overflow-hidden rounded-t-xl bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring dark:bg-muted/30"
        >
          <PostMedia post={post} fit="contain" />
          {showExceptionBadge || offerHeld ? (
            <div className="absolute left-2.5 top-2.5 flex flex-wrap gap-1.5">
              {showExceptionBadge ? (
                <WorkspaceStatusBadge
                  view={status}
                  className="bg-bg-surface/95 shadow-sm backdrop-blur-sm"
                />
              ) : null}
              {offerHeld ? (
                <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/90 px-2 py-0.5 text-[11px] font-medium text-white shadow-sm">
                  <AlertTriangle className="h-3 w-3" aria-hidden />
                  On hold
                </span>
              ) : null}
            </div>
          ) : null}
        </button>
      )}

      <div className="flex flex-1 flex-col gap-2 p-3.5">
        <div className="flex items-start justify-between gap-2">
          <button
            type="button"
            onClick={() => onOpen(post)}
            className="min-w-0 flex-1 text-left focus-visible:outline-none focus-visible:underline"
          >
            <h3 className="line-clamp-2 text-sm font-medium leading-snug text-foreground">
              {gridTitle}
            </h3>
          </button>
          <CardKebabMenu
            post={post}
            canRequestChanges={canRequestChanges}
            canArchive={canArchive}
            busy={busy}
            onOpen={onOpen}
            onAction={onAction}
          />
        </div>

        <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-xs text-muted-foreground">
          <span className="inline-flex items-center gap-1">
            <PlatformIcon platform={post.platform} />
            <span>{post.platform}</span>
          </span>
          <span aria-hidden>·</span>
          <span>{formatFormatLabel(post.content_type)}</span>
          <span aria-hidden>·</span>
          <span>
            {primaryDate.label} {formatCardDate(primaryDate.iso)}
          </span>
          <CommercialTag
            isOverstock={info.isOverstock}
            hasPromotion={info.hasPromotion}
          />
        </div>

        {userError ? (
          <p className="line-clamp-2 text-xs text-tbc-red">{userError}</p>
        ) : null}

        <div className="mt-auto flex items-center gap-2 pt-2 opacity-90 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100">
          {primaryAction && shortApproveLabel ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={busy}
              className="flex-1 font-medium text-foreground hover:border-foreground/20 hover:bg-muted"
              onClick={() =>
                primaryAction === "retry" && recovery.action === "edit_headline"
                  ? onOpen(post)
                  : onAction(post, primaryAction)
              }
            >
              {shortApproveLabel}
            </Button>
          ) : (
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="flex-1 font-medium text-foreground hover:border-foreground/20 hover:bg-muted"
              onClick={() => onOpen(post)}
            >
              {contextualFallbackLabel(post, canAuthorize, capabilities)}
            </Button>
          )}
          {actions.includes("edit_creative") ? (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={busy}
              className="shrink-0 px-2.5 text-xs text-muted-foreground hover:text-foreground"
              onClick={() => onAction(post, "edit_creative")}
            >
              Edit
            </Button>
          ) : null}
          {canRequestChanges ? (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={busy}
              className="shrink-0 px-2.5 text-xs text-muted-foreground hover:text-foreground"
              onClick={() => onOpen(post, { openFeedback: true })}
            >
              Request changes
            </Button>
          ) : null}
        </div>
      </div>
    </article>
  );
}
