"use client";

import { format } from "date-fns";
import { AlertTriangle } from "lucide-react";

import { ContentTypeBadge, PlatformBadge } from "@/components/dashboard/PlatformBadge";
import { PostMedia } from "@/components/workspace/PostMedia";
import { WorkspaceStatusBadge } from "@/components/workspace/WorkspaceStatusBadge";
import { Button } from "@/components/ui/button";
import { deriveContentUxStatus } from "@/lib/content/status";
import {
  WORKSPACE_ACTION_LABELS,
  getAvailableActions,
  getNextActionLabel,
  getPostHeadline,
  getPrimaryDate,
  type WorkspaceActionKey,
  type WorkspaceViewMode,
} from "@/lib/content/workspace";
import type { Post } from "@/lib/supabase/types";
import { cn } from "@/lib/utils";

/** Actions that run straight from the card; everything else opens the drawer. */
const QUICK_ACTIONS: WorkspaceActionKey[] = [
  "approve_idea",
  "approve_creative",
  "retry",
];

type ContentCardProps = {
  post: Post;
  layout: WorkspaceViewMode;
  canAuthorize: boolean;
  busy: boolean;
  onOpen: (post: Post) => void;
  onAction: (post: Post, action: WorkspaceActionKey) => void;
};

function formatCardDate(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? "—" : format(date, "MMM d");
}

export function ContentCard({
  post,
  layout,
  canAuthorize,
  busy,
  onOpen,
  onAction,
}: ContentCardProps) {
  const status = deriveContentUxStatus(post);
  const headline = getPostHeadline(post);
  const primaryDate = getPrimaryDate(post);
  const nextAction = getNextActionLabel(post, { canAuthorize });
  const primaryAction = getAvailableActions(post, { canAuthorize }).find(
    (action) => action !== "archive" && action !== "request_changes"
  );
  const isList = layout === "list";
  const hasError =
    status.status === "needs_attention" && Boolean(post.error_message);

  return (
    <article
      className={cn(
        "surface-card group overflow-hidden",
        isList ? "flex items-stretch" : "flex flex-col"
      )}
    >
      <button
        type="button"
        onClick={() => onOpen(post)}
        aria-label={`Open ${headline}`}
        className={cn(
          "relative shrink-0 overflow-hidden bg-bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-tbc-red/40",
          isList ? "w-24 sm:w-32" : "aspect-[4/3] w-full"
        )}
      >
        <PostMedia post={post} />
        {!isList ? (
          <span className="absolute left-2 top-2">
            <WorkspaceStatusBadge view={status} className="bg-bg-surface/90 backdrop-blur-sm" />
          </span>
        ) : null}
      </button>

      <div className="flex min-w-0 flex-1 flex-col gap-2 p-3">
        <div className="flex flex-wrap items-center gap-1.5">
          {isList ? <WorkspaceStatusBadge view={status} /> : null}
          <ContentTypeBadge contentType={post.content_type} />
          <PlatformBadge platform={post.platform} className="px-2 py-0.5" />
        </div>

        <button
          type="button"
          onClick={() => onOpen(post)}
          className="text-left focus-visible:outline-none focus-visible:underline"
        >
          <h3 className="line-clamp-2 font-display text-sm font-semibold leading-snug text-text-primary">
            {headline}
          </h3>
        </button>

        {hasError ? (
          <p className="flex items-start gap-1.5 text-xs text-tbc-red">
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
            <span className="line-clamp-2">{post.error_message}</span>
          </p>
        ) : null}

        <div className="mt-auto flex flex-wrap items-center justify-between gap-2 pt-1">
          <p className="text-xs text-text-muted">
            <span>{primaryDate.label} </span>
            <time dateTime={primaryDate.iso}>
              {formatCardDate(primaryDate.iso)}
            </time>
            {nextAction && !primaryAction ? <span> · {nextAction}</span> : null}
          </p>

          {primaryAction ? (
            <Button
              type="button"
              size="sm"
              className="h-8 px-3"
              disabled={busy}
              onClick={() =>
                QUICK_ACTIONS.includes(primaryAction)
                  ? onAction(post, primaryAction)
                  : onOpen(post)
              }
            >
              {busy ? "Working…" : WORKSPACE_ACTION_LABELS[primaryAction]}
            </Button>
          ) : null}
        </div>
      </div>
    </article>
  );
}
