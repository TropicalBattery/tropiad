import { Film, ImageIcon, Images, Play } from "lucide-react";

import { CarouselPreview } from "@/components/workspace/CarouselPreview";
import type { Post } from "@/lib/supabase/types";
import { cn } from "@/lib/utils";

type PostMediaProps = {
  post: Post;
  /** Full player controls (drawer) vs. quiet thumbnail (card). */
  controls?: boolean;
  className?: string;
};

export function getPostMedia(post: Post): {
  kind: "image" | "video" | "carousel" | "none";
  url: string | null;
  poster: string | null;
} {
  const videoUrl = post.branded_video_url ?? post.video_url ?? null;
  const type = post.content_type.trim().toLowerCase();
  const isVideoType = type === "video";
  const isCarousel = type === "carousel";

  if (isCarousel) {
    return { kind: "carousel", url: post.image_url, poster: null };
  }
  if (isVideoType && videoUrl) {
    return { kind: "video", url: videoUrl, poster: post.image_url };
  }
  if (post.image_url) {
    return { kind: "image", url: post.image_url, poster: null };
  }
  if (videoUrl) {
    return { kind: "video", url: videoUrl, poster: null };
  }
  return { kind: "none", url: null, poster: null };
}

export function PostMedia({ post, controls = false, className }: PostMediaProps) {
  const media = getPostMedia(post);

  if (media.kind === "carousel" && controls) {
    return <CarouselPreview post={post} className={className} />;
  }

  return (
    <div
      className={cn(
        "relative flex h-full w-full items-center justify-center overflow-hidden bg-bg-surface-hover",
        className
      )}
    >
      {media.kind === "carousel" && media.url ? (
        <>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={media.url}
            alt={post.concept?.slice(0, 80) ?? "Carousel preview"}
            className="h-full w-full object-cover"
            loading="lazy"
          />
          <div
            aria-hidden
            className="pointer-events-none absolute bottom-2 right-2 flex items-center gap-1 rounded-full bg-black/55 px-2 py-0.5 text-[10px] text-white"
          >
            <Images className="h-3 w-3" />
            Carousel
          </div>
        </>
      ) : null}

      {media.kind === "image" && media.url ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={media.url}
          alt={post.concept?.slice(0, 80) ?? "Content preview"}
          className="h-full w-full object-cover"
          loading="lazy"
        />
      ) : null}

      {media.kind === "video" && media.url ? (
        <>
          <video
            src={media.url}
            poster={media.poster ?? undefined}
            muted={!controls}
            controls={controls}
            playsInline
            preload="metadata"
            className={cn(
              "h-full w-full",
              controls ? "object-contain" : "object-cover"
            )}
          />
          {!controls ? (
            <div
              aria-hidden
              className="pointer-events-none absolute inset-0 flex items-center justify-center"
            >
              <div className="flex h-10 w-10 items-center justify-center rounded-full bg-black/55 backdrop-blur-sm">
                <Play className="h-4 w-4 fill-white text-white" />
              </div>
            </div>
          ) : null}
        </>
      ) : null}

      {media.kind === "none" ? (
        <div className="flex flex-col items-center gap-1.5 text-text-muted">
          {post.content_type.trim().toLowerCase() === "video" ? (
            <Film className="h-7 w-7" aria-hidden />
          ) : post.content_type.trim().toLowerCase() === "carousel" ? (
            <Images className="h-7 w-7" aria-hidden />
          ) : (
            <ImageIcon className="h-7 w-7" aria-hidden />
          )}
          <span className="text-xs">No media yet</span>
        </div>
      ) : null}
    </div>
  );
}
