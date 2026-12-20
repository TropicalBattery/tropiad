"use client";

import Link from "next/link";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import { format } from "date-fns";
import { AlertTriangle, Camera, Link2, X } from "lucide-react";
import { useEffect, useState } from "react";

import {
  getPostCommercialInfo,
  type WorkspaceProductPhotoSummary,
  type WorkspacePromotionSummary,
} from "@/components/workspace/ContentCard";
import { RejectionFeedbackModal } from "@/components/dashboard/RejectionFeedbackModal";
import { PostMedia } from "@/components/workspace/PostMedia";
import {
  ProductionProgress,
  type ProductionProgressUpdatePayload,
} from "@/components/workspace/ProductionProgress";
import { WorkspaceStatusBadge } from "@/components/workspace/WorkspaceStatusBadge";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import type { WorkspaceCapabilities } from "@/lib/content/capabilities";
import { DEFAULT_WORKSPACE_CAPABILITIES } from "@/lib/content/capabilities";
import { planWorkspaceRecovery } from "@/lib/content/recovery";
import {
  deriveContentUxStatus,
  type ContentUxStatusView,
} from "@/lib/content/status";
import {
  getTechnicalErrorDetail,
  getUserFacingErrorSummary,
} from "@/lib/content/user-errors";
import {
  WORKSPACE_ACTION_LABELS,
  getAvailableActions,
  getPostHeadline,
  isWorkspaceUatPost,
  type WorkspaceActionKey,
} from "@/lib/content/workspace";
import { stripInternalUatMarkers } from "@/lib/live-uat/isolation";
import {
  stripTechnicalResolveWarnings,
  type PostPhotoReadiness,
} from "@/lib/products/photo-readiness";
import type {
  PostWithProductionState,
  VideoExpenditureSummary,
  VideoRenderJobSnapshot,
} from "@/lib/production/progress";
import type { Post } from "@/lib/supabase/types";

export type WorkspaceActionPayload = {
  feedback?: string;
  reasons?: string[];
  artworkHeadline?: string;
};

type ContentDetailDrawerProps = {
  post: Post | null;
  open: boolean;
  initialShowFeedback?: boolean;
  productPhoto?: WorkspaceProductPhotoSummary | null;
  photoReadiness?: PostPhotoReadiness | null;
  promotion?: WorkspacePromotionSummary | null;
  canAuthorize: boolean;
  capabilities?: WorkspaceCapabilities;
  demoMode?: boolean;
  busy: boolean;
  onOpenChange: (open: boolean) => void;
  onAction: (
    post: Post,
    action: WorkspaceActionKey,
    payload?: WorkspaceActionPayload
  ) => Promise<boolean>;
  onLinkPhoto?: (post: Post, photoId?: string) => Promise<void> | void;
};

const CONFIRM_COPY: Partial<
  Record<WorkspaceActionKey, { title: string; description: string }>
> = {
  authorize_publication: {
    title: "Authorize publication?",
    description:
      "This explicitly authorizes the approved creative to be scheduled and published to social channels.",
  },
  archive: {
    title: "Archive this content?",
    description:
      "It will be hidden from the active workspace. You can still find it with “Show archived”.",
  },
};

function formatDateTime(iso: string | null): string | null {
  if (!iso) {
    return null;
  }
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? null : format(date, "MMM d, yyyy · h:mm a");
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <section className="space-y-1.5">
      <h4 className="text-xs font-medium text-muted-foreground">{label}</h4>
      {children}
    </section>
  );
}

type VideoProductionMetricsSummary = {
  engine: string | null;
  provider: string | null;
  model: string | null;
  stage: string | null;
  estimatedCredits: number | null;
  actualCredits: number | null;
  expenditure: VideoExpenditureSummary | null;
  claudeUsd: number | null;
  durationSec: number | null;
  voiceEngine: string | null;
  revisionMode: string | null;
};

type StoryboardScenePreview = {
  sceneNumber: number;
  title: string;
  durationSec: number | null;
  narration: string | null;
};

function parseStoryboardPreview(raw: unknown): {
  title: string | null;
  durationSec: number | null;
  scenes: StoryboardScenePreview[];
} | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as {
    title?: unknown;
    total_duration_sec?: unknown;
    duration_sec?: unknown;
    totalDurationSec?: unknown;
    scenes?: Array<{
      scene_number?: unknown;
      title?: unknown;
      duration_sec?: unknown;
      durationSec?: unknown;
      narration?: unknown;
    }>;
  };
  if (!Array.isArray(obj.scenes) || obj.scenes.length === 0) return null;
  const scenes: StoryboardScenePreview[] = obj.scenes.map((s, idx) => ({
    sceneNumber:
      typeof s.scene_number === "number" ? s.scene_number : idx + 1,
    title:
      typeof s.title === "string" && s.title.trim()
        ? s.title.trim()
        : `Scene ${idx + 1}`,
    durationSec:
      typeof s.duration_sec === "number"
        ? s.duration_sec
        : typeof s.durationSec === "number"
          ? s.durationSec
          : null,
    narration:
      typeof s.narration === "string" && s.narration.trim()
        ? s.narration.trim()
        : null,
  }));
  const explicitDur =
    typeof obj.total_duration_sec === "number"
      ? obj.total_duration_sec
      : typeof obj.duration_sec === "number"
        ? obj.duration_sec
        : typeof obj.totalDurationSec === "number"
          ? obj.totalDurationSec
          : null;
  const computedDur =
    explicitDur ??
    scenes.reduce((sum, s) => sum + (s.durationSec ?? 0), 0);
  return {
    title: typeof obj.title === "string" ? obj.title : null,
    durationSec: computedDur > 0 ? Number(computedDur.toFixed(1)) : null,
    scenes,
  };
}

export function ContentDetailDrawer({
  post,
  open,
  initialShowFeedback = false,
  productPhoto,
  photoReadiness,
  promotion,
  canAuthorize,
  capabilities = DEFAULT_WORKSPACE_CAPABILITIES,
  demoMode = false,
  busy,
  onOpenChange,
  onAction,
  onLinkPhoto,
}: ContentDetailDrawerProps) {
  const [showFeedback, setShowFeedback] = useState(initialShowFeedback);
  const [artworkHeadlineDraft, setArtworkHeadlineDraft] = useState("");
  const [headlineValidationErr, setHeadlineValidationErr] = useState<string | null>(null);
  const [feedback, setFeedback] = useState("");
  const [confirming, setConfirming] = useState<WorkspaceActionKey | null>(null);
  const [rejectOpen, setRejectOpen] = useState(false);
  const [videoMetrics, setVideoMetrics] =
    useState<VideoProductionMetricsSummary | null>(null);
  const [liveJob, setLiveJob] = useState<VideoRenderJobSnapshot | null>(null);
  const [liveUx, setLiveUx] = useState<ContentUxStatusView | null>(null);

  const postId = post?.id ?? null;
  const isVideoPost =
    (post?.content_type ?? "").trim().toLowerCase() === "video";

  useEffect(() => {
    setShowFeedback(initialShowFeedback);
    setFeedback("");
    setConfirming(null);
    setRejectOpen(false);
    setVideoMetrics(null);
    setLiveJob(null);
    setLiveUx(null);
  }, [postId, initialShowFeedback]);

  const handleProgressUpdate = (payload: ProductionProgressUpdatePayload) => {
    setLiveJob(payload.job);
    if (payload.ux) {
      setLiveUx(payload.ux);
    }
    const m = payload.metrics;
    const exp =
      m && typeof m.expenditure === "object" && m.expenditure
        ? (m.expenditure as Record<string, unknown>)
        : null;
    const val =
      m && typeof m.validation === "object" && m.validation
        ? (m.validation as Record<string, unknown>)
        : null;
    const expenditureSummary = payload.snapshot.expenditure ?? null;
    setVideoMetrics({
      engine: payload.engine ?? null,
      provider: typeof m?.provider === "string" ? m.provider : null,
      model: typeof m?.model === "string" ? m.model : null,
      stage: typeof m?.stage === "string" ? m.stage : null,
      estimatedCredits:
        expenditureSummary?.estimatedCredits ??
        (typeof exp?.estimatedKieCredits === "number"
          ? exp.estimatedKieCredits
          : null),
      actualCredits:
        expenditureSummary?.confirmedCredits ??
        (typeof exp?.actualKieCredits === "number"
          ? exp.actualKieCredits
          : null),
      expenditure: expenditureSummary,
      claudeUsd: typeof exp?.claudeUsd === "number" ? exp.claudeUsd : null,
      durationSec:
        typeof val?.durationSec === "number" ? val.durationSec : null,
      voiceEngine: typeof m?.voiceEngine === "string" ? m.voiceEngine : null,
      revisionMode:
        typeof m?.revisionMode === "string" ? m.revisionMode : null,
    });
  };

  if (!post) {
    return null;
  }

  const authoritativePost: PostWithProductionState = {
    ...(post as PostWithProductionState),
    latest_video_job:
      liveJob ?? (post as PostWithProductionState).latest_video_job ?? null,
  };
  const status = liveUx ?? deriveContentUxStatus(authoritativePost);
  const actions = getAvailableActions(authoritativePost, {
    canAuthorize,
    capabilities,
  });
  const primaryActions = actions.filter(
    (action) =>
      action !== "archive" &&
      action !== "request_changes" &&
      action !== "reject_idea" &&
      action !== "edit_creative"
  );
  const canRequestChanges = actions.includes("request_changes");
  const canRejectIdea = actions.includes("reject_idea");
  const canArchive = actions.includes("archive");
  const awaitingApprover =
    status.status === "approved" && !canAuthorize;
  const awaitingFinalApproval =
    status.status === "ready_for_review" && !canAuthorize;

  const dates: Array<[string, string | null]> = [
    ["Created", formatDateTime(post.created_at)],
    ["Scheduled", formatDateTime(post.scheduled_at)],
    ["Published", formatDateTime(post.published_at)],
  ];

  async function run(action: WorkspaceActionKey) {
    if (!post) {
      return;
    }
    if (action === "authorize_publication" || action === "archive") {
      setConfirming(action);
      return;
    }
    await onAction(post, action);
  }

  async function submitFeedback() {
    if (!post || !feedback.trim()) {
      return;
    }
    const ok = await onAction(post, "request_changes", {
      feedback: feedback.trim(),
    });
    if (ok) {
      setFeedback("");
      setShowFeedback(false);
    }
  }

  async function confirmAction() {
    if (!post || !confirming) {
      return;
    }
    const ok = await onAction(post, confirming);
    if (ok) {
      setConfirming(null);
    }
  }

  const confirmCopy = confirming ? CONFIRM_COPY[confirming] : undefined;

  return (
    <>
      <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
        <DialogPrimitive.Portal>
          <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-black/50 data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0" />
          <DialogPrimitive.Content className="fixed inset-y-0 right-0 z-50 flex w-full max-w-xl flex-col border-l border-border-subtle bg-bg-surface shadow-xl duration-200 focus-visible:outline-none data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:slide-out-to-right data-[state=open]:slide-in-from-right">
            <header className="flex items-start gap-3 border-b border-border-subtle p-4">
              <div className="min-w-0 flex-1 space-y-1.5">
                <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                  <WorkspaceStatusBadge view={status} />
                  <span>{post.platform}</span>
                  <span aria-hidden>·</span>
                  <span>{post.content_type}</span>
                  {post.content_category ? (
                    <>
                      <span aria-hidden>·</span>
                      <span className="capitalize">{post.content_category}</span>
                    </>
                  ) : null}
                </div>
                <DialogPrimitive.Title className="text-lg font-semibold leading-snug text-foreground">
                  {getPostCommercialInfo(post, promotion).briefHeadline ??
                    getPostHeadline(post, 140)}
                </DialogPrimitive.Title>
                <DialogPrimitive.Description className="text-sm text-muted-foreground">
                  {status.description}
                </DialogPrimitive.Description>
              </div>
              <DialogPrimitive.Close
                className="rounded-md p-1.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                aria-label="Close"
              >
                <X className="h-4 w-4" />
              </DialogPrimitive.Close>
            </header>

            <div className="flex-1 space-y-5 overflow-y-auto p-4">
              {post.image_url || post.branded_video_url || post.video_url ? (
                <div className="space-y-2">
                  <div
                    className={
                      isVideoPost && (post.branded_video_url || post.video_url)
                        ? "flex h-[min(54vh,520px)] min-h-[240px] w-full items-center justify-center overflow-hidden rounded-xl border border-border-subtle bg-black"
                        : "flex min-h-[280px] w-full items-center justify-center overflow-hidden rounded-xl border border-border-subtle bg-muted/40 p-2"
                    }
                  >
                    <PostMedia
                      post={post}
                      controls
                      className={
                        isVideoPost && (post.branded_video_url || post.video_url)
                          ? "h-full w-full"
                          : "max-h-[70vh] w-full"
                      }
                    />
                  </div>
                  <a
                    href={
                      post.branded_video_url ??
                      post.video_url ??
                      post.image_url ??
                      "#"
                    }
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex text-xs font-medium text-foreground underline-offset-2 hover:underline"
                  >
                    Open full artwork
                  </a>
                </div>
              ) : null}

              {getUserFacingErrorSummary(post, capabilities) ? (() => {
                const recovery = planWorkspaceRecovery(post, capabilities);
                const needsHeadlineEdit = recovery.action === "edit_headline";
                const existingBriefHeadline =
                  post.creative_brief &&
                  typeof post.creative_brief === "object" &&
                  typeof (post.creative_brief as { headline?: unknown }).headline === "string"
                    ? ((post.creative_brief as { headline: string }).headline ?? "").trim()
                    : "";
                return (
                  <div
                    role="alert"
                    className="space-y-3 rounded-lg border border-tbc-red/30 bg-tbc-red-light px-3 py-2.5 text-sm text-tbc-red dark:bg-tbc-red/10"
                  >
                    <div className="flex items-start gap-2">
                      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
                      <div className="space-y-1">
                        <p className="break-words">
                          {getUserFacingErrorSummary(post, capabilities)}
                        </p>
                        <p className="text-xs opacity-80">{recovery.reason}</p>
                      </div>
                    </div>
                    {needsHeadlineEdit ? (
                      <div className="space-y-2 rounded-md border border-border-subtle bg-background p-2.5 text-foreground">
                        <label
                          htmlFor={`artwork-headline-${post.id}`}
                          className="block text-xs font-medium text-foreground"
                        >
                          Artwork headline (short, complete — no ellipses)
                        </label>
                        <input
                          id={`artwork-headline-${post.id}`}
                          type="text"
                          maxLength={90}
                          placeholder={existingBriefHeadline || "e.g. Drive Into the New Year Strong"}
                          value={artworkHeadlineDraft}
                          onChange={(e) => {
                            setArtworkHeadlineDraft(e.target.value);
                            setHeadlineValidationErr(null);
                          }}
                          disabled={busy}
                          className="w-full rounded-md border border-border-subtle bg-background px-2.5 py-1.5 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-ring"
                        />
                        {headlineValidationErr ? (
                          <p className="text-xs text-tbc-red">{headlineValidationErr}</p>
                        ) : null}
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[11px] text-muted-foreground">
                            {artworkHeadlineDraft.trim().length}/90 chars · Reuses existing visual assets
                          </span>
                          <Button
                            type="button"
                            size="sm"
                            disabled={busy}
                            onClick={async () => {
                              const next = artworkHeadlineDraft.trim();
                              if (!next) {
                                setHeadlineValidationErr("Enter a concise artwork headline.");
                                return;
                              }
                              if (/…|\.\.\.$/.test(next)) {
                                setHeadlineValidationErr("Remove trailing ellipses.");
                                return;
                              }
                              const ok = await onAction(post, "retry", {
                                artworkHeadline: next,
                              });
                              if (ok) {
                                setArtworkHeadlineDraft("");
                                setHeadlineValidationErr(null);
                              }
                            }}
                          >
                            Save headline &amp; resume
                          </Button>
                        </div>
                      </div>
                    ) : null}
                  </div>
                );
              })() : null}

              {photoReadiness && photoReadiness.status !== "ready" ? (
                <div
                  role="alert"
                  className={
                    photoReadiness.canLinkNow
                      ? "space-y-2 rounded-lg border border-emerald-300/70 bg-emerald-50/85 px-3 py-2.5 text-sm text-emerald-950 dark:border-emerald-800/70 dark:bg-emerald-950/35 dark:text-emerald-100"
                      : "space-y-2 rounded-lg border border-amber-300/70 bg-amber-50/90 px-3 py-2.5 text-sm text-amber-950 dark:border-amber-800/70 dark:bg-amber-950/35 dark:text-amber-100"
                  }
                >
                  <div className="flex items-start gap-2">
                    {photoReadiness.canLinkNow ? (
                      <Link2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-700 dark:text-emerald-400" aria-hidden />
                    ) : (
                      <Camera className="mt-0.5 h-4 w-4 shrink-0 text-amber-700 dark:text-amber-400" aria-hidden />
                    )}
                    <div className="space-y-0.5">
                      <p className="font-semibold">{photoReadiness.label}</p>
                      <p className="text-xs opacity-90">{photoReadiness.message}</p>
                    </div>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {photoReadiness.canLinkNow && onLinkPhoto ? (
                      <Button
                        type="button"
                        size="sm"
                        disabled={busy}
                        onClick={() =>
                          void onLinkPhoto(
                            post,
                            photoReadiness.candidatePhotoId ?? undefined
                          )
                        }
                      >
                        {photoReadiness.actionLabel ?? "Link confirmed photo"}
                      </Button>
                    ) : photoReadiness.actionHref && photoReadiness.actionLabel ? (
                      <Button asChild size="sm" variant="outline">
                        <Link href={photoReadiness.actionHref}>
                          {photoReadiness.actionLabel}
                        </Link>
                      </Button>
                    ) : null}
                  </div>
                </div>
              ) : null}

              {post.concept ? (
                <Field label="Marketing concept">
                  <p className="whitespace-pre-wrap text-sm leading-relaxed text-foreground">
                    {stripTechnicalResolveWarnings(
                      stripInternalUatMarkers(post.concept)
                    ) || stripTechnicalResolveWarnings(post.concept)}
                  </p>
                </Field>
              ) : null}

              <Field label="Caption & hashtags">
                {post.caption ? (
                  <p className="whitespace-pre-wrap text-sm leading-relaxed text-foreground">
                    {stripTechnicalResolveWarnings(post.caption)}
                  </p>
                ) : (
                  <p className="text-sm text-muted-foreground">No caption yet.</p>
                )}
                {post.hashtags?.length ? (
                  <p className="text-xs text-muted-foreground">
                    {post.hashtags
                      .map((tag) => (tag.startsWith("#") ? tag : `#${tag}`))
                      .join(" ")}
                  </p>
                ) : null}
              </Field>

              {(() => {
                const info = getPostCommercialInfo(post, promotion);
                const skuDisplay = info.sku ?? productPhoto?.sku ?? null;
                const productNameDisplay =
                  info.productName ?? productPhoto?.name ?? null;
                if (!info.isOverstock && !info.hasPromotion && !productPhoto) {
                  return null;
                }
                const commercialLabel =
                  info.isOverstock && info.hasPromotion
                    ? "Overstock + Promotion"
                    : info.isOverstock
                      ? "Overstock"
                      : info.hasPromotion
                        ? "Promotion"
                        : "Featured product";
                return (
                  <Field label="Product & promotion">
                    <div className="flex items-start gap-3 rounded-lg border border-border-subtle bg-muted/30 p-3 text-sm">
                      {productPhoto?.url ? (
                        <div className="h-16 w-16 shrink-0 overflow-hidden rounded-lg border border-border-subtle bg-bg-surface p-1">
                          {/* eslint-disable-next-line @next/next/no-img-element */}
                          <img
                            src={productPhoto.url}
                            alt={productNameDisplay ?? "Featured product"}
                            className="h-full w-full object-contain"
                          />
                        </div>
                      ) : null}
                      <div className="min-w-0 flex-1 space-y-1.5">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="inline-flex items-center rounded-md bg-muted px-2 py-0.5 text-xs font-medium text-muted-foreground">
                            {commercialLabel}
                          </span>
                          {info.isUatOffer ? (
                            <span className="inline-flex items-center rounded-md bg-muted px-2 py-0.5 text-xs font-medium text-muted-foreground">
                              UAT test offer
                            </span>
                          ) : null}
                        </div>
                        {skuDisplay || productNameDisplay ? (
                          <p className="text-xs text-muted-foreground">
                            {skuDisplay ? (
                              <>
                                SKU:{" "}
                                <span className="font-medium text-foreground">
                                  {skuDisplay}
                                </span>
                              </>
                            ) : null}
                            {skuDisplay && productNameDisplay ? " · " : ""}
                            {productNameDisplay ? (
                              <span className="text-foreground">
                                {productNameDisplay}
                              </span>
                            ) : null}
                          </p>
                        ) : null}
                        {info.quantityAvailable != null ||
                        info.monthsOfCover != null ? (
                          <p className="text-xs text-muted-foreground">
                            {info.quantityAvailable != null
                              ? `${Math.round(info.quantityAvailable).toLocaleString()} available`
                              : ""}
                            {info.quantityAvailable != null &&
                            info.monthsOfCover != null
                              ? " · "
                              : ""}
                            {info.monthsOfCover != null
                              ? `${info.monthsOfCover.toFixed(1)} months cover`
                              : ""}
                          </p>
                        ) : null}
                        {info.promotionTitle || info.advertisedPrice != null ? (
                          <p className="text-xs text-muted-foreground">
                            {info.promotionTitle ? (
                              <span>{info.promotionTitle}</span>
                            ) : null}
                            {info.promotionTitle && info.advertisedPrice != null
                              ? " · "
                              : ""}
                            {info.advertisedPrice != null ? (
                              <span className="font-medium text-foreground">
                                J${info.advertisedPrice.toLocaleString()}
                              </span>
                            ) : null}
                          </p>
                        ) : null}
                        {info.campaignAngle ? (
                          <p className="text-xs text-muted-foreground">
                            Angle:{" "}
                            <span className="text-foreground">
                              {info.campaignAngle}
                            </span>
                          </p>
                        ) : null}
                        {info.targetAudience ? (
                          <p className="text-xs text-muted-foreground">
                            Audience:{" "}
                            <span className="text-foreground">
                              {info.targetAudience}
                            </span>
                          </p>
                        ) : null}
                      </div>
                    </div>
                  </Field>
                );
              })()}

              {post.edit_feedback &&
              (status.status === "changes_requested" ||
                post.gate2_status === "edit_requested") ? (
                <Field label="Revision history">
                  <p className="whitespace-pre-wrap rounded-lg border border-border-subtle bg-muted/30 p-3 text-sm text-foreground">
                    {post.edit_feedback}
                  </p>
                </Field>
              ) : null}

              <details
                open={
                  status.status === "generating" ||
                  status.status === "waiting" ||
                  status.status === "needs_attention" ||
                  status.status === "changes_requested"
                }
                className="rounded-lg border border-border-subtle px-3 py-2.5 text-sm"
              >
                <summary className="cursor-pointer text-xs font-medium text-muted-foreground hover:text-foreground">
                  Production details & timeline
                </summary>
                <div className="mt-3 space-y-3">
                  <ProductionProgress
                    post={authoritativePost}
                    uxStatus={status.status}
                    demoMode={demoMode}
                    onProgressUpdate={handleProgressUpdate}
                  />
                  {isVideoPost ? (() => {
                    const sb = parseStoryboardPreview(
                      (post as Post & { video_storyboard?: unknown })
                        .video_storyboard
                    );
                    const providerLabel =
                      videoMetrics?.provider === "kie.ai" ||
                      post.media_provider === "cinematic-kie"
                        ? "Kie.ai · Seedance 1.0 Pro Fast"
                        : post.media_provider === "programmatic-video-v3"
                          ? "Programmatic Video V3"
                          : videoMetrics?.provider ?? post.media_provider ?? "Pending";
                    const durationVal =
                      videoMetrics?.durationSec ?? sb?.durationSec ?? null;
                    const exp = videoMetrics?.expenditure ?? null;
                    return (
                      <div className="space-y-2.5 rounded-md border border-border-subtle bg-muted/20 p-2.5 text-xs">
                        <dl className="grid grid-cols-2 gap-2">
                          <div>
                            <dt className="text-muted-foreground">Provider & model</dt>
                            <dd className="font-medium text-foreground">{providerLabel}</dd>
                          </div>
                          {durationVal != null ? (
                            <div>
                              <dt className="text-muted-foreground">Duration</dt>
                              <dd className="font-medium text-foreground">{durationVal}s</dd>
                            </div>
                          ) : null}
                          {exp ? (
                            <div>
                              <dt className="text-muted-foreground">Kie.ai credits</dt>
                              <dd className="font-medium tabular-nums text-foreground">
                                {exp.confirmedCredits} confirmed /{" "}
                                {exp.estimatedCredits} est. ({exp.completedClips}/
                                {exp.totalClips} clips)
                                {exp.reconciliationPending
                                  ? " · Pending reconciliation"
                                  : ""}
                              </dd>
                            </div>
                          ) : videoMetrics?.estimatedCredits != null ||
                            videoMetrics?.actualCredits != null ? (
                            <div>
                              <dt className="text-muted-foreground">Kie.ai credits</dt>
                              <dd className="font-medium tabular-nums text-foreground">
                                {videoMetrics.actualCredits ?? 0} confirmed /{" "}
                                {videoMetrics.estimatedCredits ?? 64} est.
                              </dd>
                            </div>
                          ) : null}
                          {videoMetrics?.voiceEngine ? (
                            <div>
                              <dt className="text-muted-foreground">Voiceover</dt>
                              <dd className="font-medium text-foreground">
                                {videoMetrics.voiceEngine === "kokoro"
                                  ? "Kokoro (local)"
                                  : videoMetrics.voiceEngine}
                              </dd>
                            </div>
                          ) : null}
                        </dl>
                        {sb ? (
                          <div className="space-y-1 border-t border-border-subtle pt-2">
                            <p className="font-medium text-foreground">
                              Storyboard{sb.title ? `: ${sb.title}` : ""}
                            </p>
                            <ol className="space-y-1 text-muted-foreground">
                              {sb.scenes.map((scene) => (
                                <li key={scene.sceneNumber}>
                                  <span className="font-medium text-foreground">
                                    {scene.sceneNumber}. {scene.title}
                                  </span>
                                  {scene.durationSec != null
                                    ? ` (${scene.durationSec}s)`
                                    : ""}
                                  {scene.narration ? ` — ${scene.narration}` : ""}
                                </li>
                              ))}
                            </ol>
                          </div>
                        ) : null}
                      </div>
                    );
                  })() : null}
                  <dl className="grid grid-cols-1 gap-2 text-xs sm:grid-cols-3">
                    {dates
                      .filter(([, value]) => value)
                      .map(([label, value]) => (
                        <div key={label}>
                          <dt className="text-muted-foreground">{label}</dt>
                          <dd className="font-medium text-foreground">{value}</dd>
                        </div>
                      ))}
                  </dl>
                  {getTechnicalErrorDetail(post) ? (
                    <p className="whitespace-pre-wrap break-words rounded-md border border-border-subtle bg-muted/40 px-2.5 py-2 text-xs text-muted-foreground">
                      {getTechnicalErrorDetail(post)}
                    </p>
                  ) : null}
                </div>
              </details>

              {showFeedback ? (
                <div className="space-y-2 rounded-lg border border-border-subtle p-3">
                  <Label htmlFor={`changes-${post.id}`}>
                    What should change?
                  </Label>
                  <Textarea
                    id={`changes-${post.id}`}
                    value={feedback}
                    onChange={(event) => setFeedback(event.target.value)}
                    placeholder="Describe the caption or visual changes you want."
                    rows={4}
                    disabled={busy}
                  />
                  <div className="flex justify-end gap-2">
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      disabled={busy}
                      onClick={() => setShowFeedback(false)}
                    >
                      Cancel
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      disabled={busy || !feedback.trim()}
                      onClick={() => void submitFeedback()}
                    >
                      {busy ? "Sending…" : "Send request"}
                    </Button>
                  </div>
                </div>
              ) : null}
            </div>

            <footer className="space-y-2 border-t border-border-subtle p-4">
              {demoMode && canAuthorize && status.status === "approved" ? (
                <p className="text-xs text-text-muted">
                  Demo mode: publication authorization is disabled.
                </p>
              ) : null}
              {status.status === "approved" && isWorkspaceUatPost(post) ? (
                <p className="text-xs text-text-muted">
                  Creative approved. Social publishing stays blocked for this
                  controlled UAT campaign.
                </p>
              ) : awaitingApprover ? (
                <p className="text-xs text-text-muted">
                  Creative approved. An approver must authorize publication.
                </p>
              ) : awaitingFinalApproval ? (
                <p className="text-xs text-text-muted">
                  Final approval requires the approver role. You can request changes.
                </p>
              ) : null}
              <div className="flex flex-wrap gap-2">
                {primaryActions.map((action) => {
                  const blockedByPhoto =
                    action === "approve_idea" &&
                    Boolean(photoReadiness?.blocksProduction);
                  return (
                    <Button
                      key={action}
                      type="button"
                      disabled={busy || blockedByPhoto}
                      title={
                        blockedByPhoto && photoReadiness
                          ? `${photoReadiness.label}: ${photoReadiness.message}`
                          : undefined
                      }
                      onClick={() => void run(action)}
                    >
                      {WORKSPACE_ACTION_LABELS[action]}
                    </Button>
                  );
                })}
                {canRejectIdea ? (
                  <Button
                    type="button"
                    variant="outline"
                    disabled={busy}
                    onClick={() => setRejectOpen(true)}
                  >
                    {WORKSPACE_ACTION_LABELS.reject_idea}
                  </Button>
                ) : null}
                {actions.includes("edit_creative") ? (
                  <Button
                    type="button"
                    variant="outline"
                    disabled={busy}
                    onClick={() => void run("edit_creative")}
                  >
                    {WORKSPACE_ACTION_LABELS.edit_creative}
                  </Button>
                ) : null}
                {canRequestChanges && !showFeedback ? (
                  <Button
                    type="button"
                    variant="outline"
                    disabled={busy}
                    onClick={() => setShowFeedback(true)}
                  >
                    {WORKSPACE_ACTION_LABELS.request_changes}
                  </Button>
                ) : null}
                {canArchive ? (
                  <Button
                    type="button"
                    variant="ghost"
                    className="ml-auto"
                    disabled={busy}
                    onClick={() => void run("archive")}
                  >
                    {WORKSPACE_ACTION_LABELS.archive}
                  </Button>
                ) : null}
              </div>
            </footer>
          </DialogPrimitive.Content>
        </DialogPrimitive.Portal>
      </DialogPrimitive.Root>

      <RejectionFeedbackModal
        open={rejectOpen}
        onOpenChange={(next) => {
          if (!busy) {
            setRejectOpen(next);
          }
        }}
        gate="gate1"
        hasVisual={Boolean(post.image_url || post.branded_video_url || post.video_url)}
        isSubmitting={busy}
        onConfirm={async (reasons, freeText) => {
          const ok = await onAction(post, "reject_idea", {
            reasons,
            feedback: freeText,
          });
          if (ok) {
            setRejectOpen(false);
            onOpenChange(false);
          }
        }}
      />

      <AlertDialog
        open={confirming !== null}
        onOpenChange={(next) => {
          if (!next && !busy) {
            setConfirming(null);
          }
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{confirmCopy?.title}</AlertDialogTitle>
            <AlertDialogDescription>
              {confirmCopy?.description}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              disabled={busy}
              onClick={(event) => {
                event.preventDefault();
                void confirmAction();
              }}
            >
              {busy
                ? "Working…"
                : confirming
                  ? WORKSPACE_ACTION_LABELS[confirming]
                  : "Confirm"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
