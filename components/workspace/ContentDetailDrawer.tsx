"use client";

import * as DialogPrimitive from "@radix-ui/react-dialog";
import { format } from "date-fns";
import { AlertTriangle, X } from "lucide-react";
import { useEffect, useState } from "react";

import { ContentTypeBadge, PlatformBadge } from "@/components/dashboard/PlatformBadge";
import { PostMedia } from "@/components/workspace/PostMedia";
import { ProductionProgress } from "@/components/workspace/ProductionProgress";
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
import { deriveContentUxStatus } from "@/lib/content/status";
import {
  WORKSPACE_ACTION_LABELS,
  getAvailableActions,
  getPostHeadline,
  type WorkspaceActionKey,
} from "@/lib/content/workspace";
import type { Post } from "@/lib/supabase/types";

export type WorkspaceActionPayload = { feedback?: string };

type ContentDetailDrawerProps = {
  post: Post | null;
  open: boolean;
  canAuthorize: boolean;
  demoMode?: boolean;
  busy: boolean;
  onOpenChange: (open: boolean) => void;
  onAction: (
    post: Post,
    action: WorkspaceActionKey,
    payload?: WorkspaceActionPayload
  ) => Promise<boolean>;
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
      <h4 className="micro-label">{label}</h4>
      {children}
    </section>
  );
}

export function ContentDetailDrawer({
  post,
  open,
  canAuthorize,
  demoMode = false,
  busy,
  onOpenChange,
  onAction,
}: ContentDetailDrawerProps) {
  const [showFeedback, setShowFeedback] = useState(false);
  const [feedback, setFeedback] = useState("");
  const [confirming, setConfirming] = useState<WorkspaceActionKey | null>(null);

  const postId = post?.id ?? null;
  useEffect(() => {
    setShowFeedback(false);
    setFeedback("");
    setConfirming(null);
  }, [postId]);

  if (!post) {
    return null;
  }

  const status = deriveContentUxStatus(post);
  const actions = getAvailableActions(post, { canAuthorize });
  const primaryActions = actions.filter(
    (action) => action !== "archive" && action !== "request_changes"
  );
  const canRequestChanges = actions.includes("request_changes");
  const canArchive = actions.includes("archive");
  const awaitingApprover =
    status.status === "approved" && !canAuthorize;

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
              <div className="min-w-0 flex-1 space-y-2">
                <div className="flex flex-wrap items-center gap-1.5">
                  <WorkspaceStatusBadge view={status} />
                  <ContentTypeBadge contentType={post.content_type} />
                  <PlatformBadge platform={post.platform} className="px-2 py-0.5" />
                </div>
                <DialogPrimitive.Title className="font-display text-lg font-semibold leading-snug text-text-primary">
                  {getPostHeadline(post, 140)}
                </DialogPrimitive.Title>
                <DialogPrimitive.Description className="text-sm text-text-muted">
                  {status.description}
                </DialogPrimitive.Description>
              </div>
              <DialogPrimitive.Close
                className="rounded-md p-1.5 text-text-muted transition-colors hover:bg-bg-surface-hover hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tbc-red/30"
                aria-label="Close"
              >
                <X className="h-4 w-4" />
              </DialogPrimitive.Close>
            </header>

            <div className="flex-1 space-y-5 overflow-y-auto p-4">
              <div className="aspect-[4/3] w-full overflow-hidden rounded-xl border border-border-subtle bg-bg-surface-hover">
                <PostMedia post={post} controls />
              </div>

              <ProductionProgress
                post={post}
                uxStatus={status.status}
                demoMode={demoMode}
              />

              {post.error_message ? (
                <div
                  role="alert"
                  className="flex items-start gap-2 rounded-lg border border-tbc-red/30 bg-tbc-red-light px-3 py-2.5 text-sm text-tbc-red dark:bg-tbc-red/10"
                >
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
                  <p className="break-words">{post.error_message}</p>
                </div>
              ) : null}

              {post.edit_feedback &&
              (status.status === "changes_requested" ||
                post.gate2_status === "edit_requested") ? (
                <Field label="Requested changes">
                  <p className="whitespace-pre-wrap text-sm text-text-primary">
                    {post.edit_feedback}
                  </p>
                </Field>
              ) : null}

              {post.concept ? (
                <Field label="Concept">
                  <p className="whitespace-pre-wrap text-sm text-text-primary">
                    {post.concept}
                  </p>
                </Field>
              ) : null}

              <Field label="Caption">
                {post.caption ? (
                  <p className="whitespace-pre-wrap text-sm text-text-primary">
                    {post.caption}
                  </p>
                ) : (
                  <p className="text-sm text-text-muted">No caption yet.</p>
                )}
                {post.hashtags?.length ? (
                  <p className="text-xs text-text-muted">
                    {post.hashtags
                      .map((tag) => (tag.startsWith("#") ? tag : `#${tag}`))
                      .join(" ")}
                  </p>
                ) : null}
              </Field>

              <dl className="grid grid-cols-1 gap-2 text-sm sm:grid-cols-3">
                {dates
                  .filter(([, value]) => value)
                  .map(([label, value]) => (
                    <div key={label}>
                      <dt className="micro-label">{label}</dt>
                      <dd className="text-text-primary">{value}</dd>
                    </div>
                  ))}
              </dl>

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
              {awaitingApprover ? (
                <p className="text-xs text-text-muted">
                  Creative approved. An approver must authorize publication.
                </p>
              ) : null}
              <div className="flex flex-wrap gap-2">
                {primaryActions.map((action) => (
                  <Button
                    key={action}
                    type="button"
                    disabled={busy}
                    onClick={() => void run(action)}
                  >
                    {WORKSPACE_ACTION_LABELS[action]}
                  </Button>
                ))}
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
