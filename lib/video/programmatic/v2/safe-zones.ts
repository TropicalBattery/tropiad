/**
 * Social safe zones for 9:16 (Instagram Reels / TikTok style overlays).
 * Fractions of canvas width/height inset from each edge.
 */
export type SafeZone = {
  top: number;
  bottom: number;
  left: number;
  right: number;
  /** Inner content band recommended for primary headlines. */
  contentTop: number;
  contentBottom: number;
};

/** Conservative reels safe zone — accounts for UI chrome top/bottom. */
export const REELS_SAFE_ZONE: SafeZone = {
  top: 0.08,
  bottom: 0.14,
  left: 0.06,
  right: 0.06,
  contentTop: 0.12,
  contentBottom: 0.72,
};

export function rectInsideSafeZone(
  rect: { x: number; y: number; w: number; h: number },
  zone: SafeZone = REELS_SAFE_ZONE
): boolean {
  const right = rect.x + rect.w;
  const bottom = rect.y + rect.h;
  return (
    rect.x >= zone.left - 0.001 &&
    right <= 1 - zone.right + 0.001 &&
    rect.y >= zone.top - 0.001 &&
    bottom <= 1 - zone.bottom + 0.001
  );
}

export function clampRectToSafeZone(
  rect: { x: number; y: number; w: number; h: number },
  zone: SafeZone = REELS_SAFE_ZONE
): { x: number; y: number; w: number; h: number } {
  const maxW = 1 - zone.left - zone.right;
  const maxH = 1 - zone.top - zone.bottom;
  const w = Math.min(rect.w, maxW);
  const h = Math.min(rect.h, maxH);
  const x = Math.min(Math.max(rect.x, zone.left), 1 - zone.right - w);
  const y = Math.min(Math.max(rect.y, zone.top), 1 - zone.bottom - h);
  return { x, y, w, h };
}
