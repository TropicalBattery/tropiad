"use client";

import { ChevronLeft, ChevronRight, ImageIcon } from "lucide-react";
import { useMemo, useState } from "react";

import { Button } from "@/components/ui/button";
import { parseCarouselDocument } from "@/lib/creative/carousel/document";
import type { Post } from "@/lib/supabase/types";
import { cn } from "@/lib/utils";

type CarouselPreviewProps = {
  post: Post;
  className?: string;
};

function slideUrlsFromPost(post: Post): string[] {
  const doc = parseCarouselDocument(
    (post as Post & { carousel_document?: unknown }).carousel_document
  );
  const fromDoc = (
    doc as (ReturnType<typeof parseCarouselDocument> & {
      slideUrls?: string[];
    }) | null
  )?.slideUrls;
  if (Array.isArray(fromDoc) && fromDoc.every((u) => typeof u === "string")) {
    return fromDoc.filter(Boolean);
  }
  return post.image_url ? [post.image_url] : [];
}

export function CarouselPreview({ post, className }: CarouselPreviewProps) {
  const urls = useMemo(() => slideUrlsFromPost(post), [post]);
  const [index, setIndex] = useState(0);
  const safeIndex = urls.length ? Math.min(index, urls.length - 1) : 0;
  const current = urls[safeIndex] ?? null;

  if (urls.length === 0) {
    return (
      <div
        className={cn(
          "flex h-full w-full flex-col items-center justify-center gap-1.5 bg-bg-surface-hover text-text-muted",
          className
        )}
      >
        <ImageIcon className="h-7 w-7" aria-hidden />
        <span className="text-xs">No carousel slides yet</span>
      </div>
    );
  }

  return (
    <div className={cn("relative flex h-full w-full flex-col", className)}>
      <div className="relative min-h-0 flex-1 overflow-hidden bg-bg-surface-hover">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={current ?? undefined}
          alt={`Slide ${safeIndex + 1} of ${urls.length}`}
          className="h-full w-full object-contain"
        />
        {urls.length > 1 ? (
          <>
            <Button
              type="button"
              size="icon"
              variant="secondary"
              className="absolute left-2 top-1/2 h-8 w-8 -translate-y-1/2"
              aria-label="Previous slide"
              onClick={() =>
                setIndex((value) => (value - 1 + urls.length) % urls.length)
              }
            >
              <ChevronLeft className="h-4 w-4" />
            </Button>
            <Button
              type="button"
              size="icon"
              variant="secondary"
              className="absolute right-2 top-1/2 h-8 w-8 -translate-y-1/2"
              aria-label="Next slide"
              onClick={() => setIndex((value) => (value + 1) % urls.length)}
            >
              <ChevronRight className="h-4 w-4" />
            </Button>
          </>
        ) : null}
        <div className="absolute bottom-2 left-1/2 -translate-x-1/2 rounded-full bg-black/55 px-2.5 py-0.5 text-xs text-white">
          {safeIndex + 1} / {urls.length}
        </div>
      </div>
      {urls.length > 1 ? (
        <div className="flex gap-1.5 overflow-x-auto border-t border-border-subtle bg-bg-surface p-2">
          {urls.map((url, i) => (
            <button
              key={`${url}-${i}`}
              type="button"
              onClick={() => setIndex(i)}
              className={cn(
                "h-14 w-14 shrink-0 overflow-hidden rounded-md border",
                i === safeIndex
                  ? "border-tbc-red ring-1 ring-tbc-red/40"
                  : "border-border-subtle opacity-80 hover:opacity-100"
              )}
              aria-label={`Go to slide ${i + 1}`}
              aria-current={i === safeIndex}
            >
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={url} alt="" className="h-full w-full object-contain bg-bg-surface-hover" />
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
