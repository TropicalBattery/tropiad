"use client";

import { Film, ImageIcon, Images, Play, RotateCcw } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";

import { CarouselPreview } from "@/components/workspace/CarouselPreview";
import { stripInternalUatMarkers } from "@/lib/live-uat/isolation";
import type { Post } from "@/lib/supabase/types";
import { cn } from "@/lib/utils";

type PostMediaProps = {
  post: Post;
  /** Full player controls immediately visible (drawer) vs. click-to-play card player. */
  controls?: boolean;
  className?: string;
  /**
   * Card thumbnails default to contain so logos/CTAs stay visible.
   * Pass "cover" only when intentional crop is required.
   */
  fit?: "contain" | "cover";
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

/** CSS aspect-ratio from post.aspect_ratio (fallback 4/5). */
export function aspectRatioClassForPost(post: Post): string {
  const raw = (post.aspect_ratio ?? "").trim();
  switch (raw) {
    case "1:1":
      return "aspect-square";
    case "9:16":
      return "aspect-[9/16]";
    case "16:9":
      return "aspect-video";
    case "4:5":
      return "aspect-[4/5]";
    default: {
      const type = post.content_type.trim().toLowerCase();
      if (type === "video") return "aspect-[9/16]";
      if (type === "carousel") return "aspect-square";
      return "aspect-[4/5]";
    }
  }
}

function getCarouselSlideCount(post: Post): number | null {
  const doc = (post as Post & { carousel_document?: unknown }).carousel_document;
  if (!doc || typeof doc !== "object") return null;
  const slides = (doc as { slides?: unknown }).slides;
  return Array.isArray(slides) && slides.length > 0 ? slides.length : null;
}

function getVideoDurationLabel(post: Post): string | null {
  const board = (post as Post & { video_storyboard?: unknown }).video_storyboard;
  if (!board || typeof board !== "object") return null;
  const b = board as {
    duration_sec?: unknown;
    total_duration_sec?: unknown;
    totalDurationSec?: unknown;
    scenes?: Array<{ duration_sec?: unknown; durationSec?: unknown }>;
  };
  let secs =
    typeof b.total_duration_sec === "number"
      ? b.total_duration_sec
      : typeof b.duration_sec === "number"
        ? b.duration_sec
        : typeof b.totalDurationSec === "number"
          ? b.totalDurationSec
          : 0;
  if (secs <= 0 && Array.isArray(b.scenes)) {
    secs = b.scenes.reduce((sum, s) => {
      const d =
        typeof s?.duration_sec === "number"
          ? s.duration_sec
          : typeof s?.durationSec === "number"
            ? s.durationSec
            : 0;
      return sum + d;
    }, 0);
  }
  if (!Number.isFinite(secs) || secs <= 0) return null;
  const rounded = Math.round(secs);
  const mins = Math.floor(rounded / 60);
  const rem = rounded % 60;
  return `${mins}:${rem.toString().padStart(2, "0")}`;
}

function InteractiveVideoPlayer({
  url,
  poster,
  title,
  alwaysShowControls,
  durationLabel,
  fitClass,
}: {
  url: string;
  poster: string | null;
  title: string;
  alwaysShowControls: boolean;
  durationLabel: string | null;
  fitClass: string;
}) {
  const instanceId = useId();
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [activated, setActivated] = useState(alwaysShowControls);
  const [hasStarted, setHasStarted] = useState(false);
  const [isPlaying, setIsPlaying] = useState(false);
  const [hasEnded, setHasEnded] = useState(false);
  const [playbackError, setPlaybackError] = useState<string | null>(null);

  // Reset playback state if the underlying media URL changes.
  useEffect(() => {
    setActivated(alwaysShowControls);
    setHasStarted(false);
    setIsPlaying(false);
    setHasEnded(false);
    setPlaybackError(null);
  }, [url, alwaysShowControls]);

  // Pause this player if another video player in the workspace starts playing.
  useEffect(() => {
    const onOtherPlay = (event: Event) => {
      const detail = (event as CustomEvent<{ id?: string }>).detail;
      if (detail?.id && detail.id !== instanceId && videoRef.current) {
        if (!videoRef.current.paused) {
          videoRef.current.pause();
        }
      }
    };
    window.addEventListener("tropiad:video-play", onOtherPlay);
    return () => {
      window.removeEventListener("tropiad:video-play", onOtherPlay);
    };
  }, [instanceId]);

  const handleStartPlayback = async (
    event: React.MouseEvent<HTMLButtonElement>
  ) => {
    event.stopPropagation();
    const video = videoRef.current;
    if (!video) return;

    setPlaybackError(null);
    setActivated(true);

    if (hasEnded || (Number.isFinite(video.duration) && video.currentTime >= video.duration - 0.1)) {
      video.currentTime = 0;
      setHasEnded(false);
    }

    // Ensure narration and music are audible on user-initiated playback.
    video.muted = false;
    if (video.volume === 0) {
      video.volume = 1;
    }

    try {
      await video.play();
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : "Unable to start video playback in this browser.";
      setPlaybackError(msg);
    }
  };

  const showNativeControls = alwaysShowControls || activated;
  const showCenterPlayOverlay = !isPlaying && (!hasStarted || hasEnded);

  return (
    <div className="relative flex h-full w-full items-center justify-center bg-black">
      <video
        ref={videoRef}
        src={url}
        poster={poster ?? undefined}
        controls={showNativeControls}
        playsInline
        preload="metadata"
        className={cn("h-full w-full max-h-full max-w-full", fitClass)}
        onPlay={() => {
          setIsPlaying(true);
          setHasStarted(true);
          setHasEnded(false);
          setActivated(true);
          setPlaybackError(null);
          window.dispatchEvent(
            new CustomEvent("tropiad:video-play", {
              detail: { id: instanceId },
            })
          );
        }}
        onPause={() => {
          setIsPlaying(false);
        }}
        onEnded={() => {
          setIsPlaying(false);
          setHasEnded(true);
        }}
        onError={() => {
          const mediaError = videoRef.current?.error;
          setIsPlaying(false);
          setPlaybackError(
            mediaError?.message ||
              "Video playback failed to load. Try opening the direct video file."
          );
        }}
      />

      {showCenterPlayOverlay ? (
        <button
          type="button"
          onClick={(e) => void handleStartPlayback(e)}
          aria-label={hasEnded ? `Replay ${title}` : `Play ${title}`}
          className="absolute left-1/2 top-1/2 z-10 flex h-12 w-12 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full bg-black/75 text-white shadow-lg ring-2 ring-white/80 backdrop-blur-sm transition-transform hover:scale-105 hover:bg-black/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-tbc-red"
        >
          {hasEnded ? (
            <RotateCcw className="h-5 w-5" aria-hidden />
          ) : (
            <Play className="ml-0.5 h-5 w-5 fill-white text-white" aria-hidden />
          )}
        </button>
      ) : null}

      {!showNativeControls && durationLabel ? (
        <div
          aria-hidden
          className="pointer-events-none absolute bottom-2 right-2 rounded-full bg-black/70 px-2 py-0.5 text-[11px] font-medium text-white tabular-nums"
        >
          {durationLabel}
        </div>
      ) : null}

      {playbackError ? (
        <div
          role="alert"
          className="absolute inset-x-2 top-2 z-20 rounded-md bg-black/85 px-2.5 py-1.5 text-xs text-white"
        >
          {playbackError}
        </div>
      ) : null}
    </div>
  );
}

export function PostMedia({
  post,
  controls = false,
  className,
  fit,
}: PostMediaProps) {
  const media = getPostMedia(post);
  const objectFit = fit ?? "contain";
  const fitClass =
    objectFit === "cover" ? "object-cover" : "object-contain";
  const slideCount =
    media.kind === "carousel" ? getCarouselSlideCount(post) : null;
  const videoDuration =
    media.kind === "video" ? getVideoDurationLabel(post) : null;
  const title =
    stripInternalUatMarkers(post.concept ?? "").slice(0, 80) || "video";

  if (media.kind === "carousel" && controls) {
    return <CarouselPreview post={post} className={className} />;
  }

  return (
    <div
      className={cn(
        "relative flex h-full w-full items-center justify-center overflow-hidden bg-muted/40 dark:bg-muted/20",
        className
      )}
    >
      {media.kind === "carousel" && media.url ? (
        <>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={media.url}
            alt={post.concept?.slice(0, 80) ?? "Carousel preview"}
            className={cn("h-full w-full", fitClass)}
            loading="lazy"
          />
          <div
            aria-hidden
            className="pointer-events-none absolute bottom-2 right-2 flex items-center gap-1 rounded-full bg-black/65 px-2 py-0.5 text-[11px] font-medium text-white"
          >
            <Images className="h-3 w-3" />
            {slideCount ? `1/${slideCount}` : "Carousel"}
          </div>
        </>
      ) : null}

      {media.kind === "image" && media.url ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={media.url}
          alt={post.concept?.slice(0, 80) ?? "Content preview"}
          className={cn("h-full w-full", fitClass)}
          loading="lazy"
        />
      ) : null}

      {media.kind === "video" && media.url ? (
        <InteractiveVideoPlayer
          url={media.url}
          poster={media.poster}
          title={title}
          alwaysShowControls={controls}
          durationLabel={videoDuration}
          fitClass={fitClass}
        />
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
