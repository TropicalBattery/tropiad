# Phase 3D — True carousel production

**Status:** Engine + UX complete locally. Feature-flagged off by default.

## Completed
- Validated carousel document (`lib/creative/carousel/types.ts`, `document.ts`) with intro / body / CTA roles, configurable slide count, shared branding, aspect ratio.
- Programmatic Sharp/SVG slide composition (`compose-slide.ts`) — does not require AI generation per slide.
- Durable production path (`produce.ts`): per-slide status, media URL, order, attempts, errors; refuses ready until all slides validate.
- Single-slide retry API: `POST /api/posts/[id]/carousel/retry-slide`.
- Visual pipeline wires carousel when `content_type=carousel` and `CREATIVE_CAROUSEL_ENABLED=true`.
- Workspace preview: `CarouselPreview` with thumbnails + prev/next; card shows cover + carousel hint.
- Publishing helper updated to emit multi-image media items from `slideUrls` (no live publish executed).

## Enablement
1. Apply consolidated migration (`carousel_slides`, `carousel_document`).
2. Set `CREATIVE_CAROUSEL_ENABLED=true` in local `.env.local` for testing.
3. Keep production flag off until acceptance.

## Platform notes (no live publish)
- Zernio create-post media array supports multiple `{ type: "image", url }` items.
- Instagram carousels typically allow up to 10 images; document `slideCount` capped at 10.
- Platform-specific rejection remains Zernio/platform responsibility — not exercised live.

## Migrations
`ads.carousel_slides` + `ads.posts.carousel_document` in `20261208150000_phase3_consolidated.sql`.

## Limitations
- Optional Cloudflare AI backgrounds supported as a flag on slides but not required.
- Slide reorder UI deferred (order stored in document; safe reorder after migration when enabled).
- Table persistence soft-fails until migration; cover image + JSON document still persist.

## API costs
None for programmatic slides. AI backgrounds remain opt-in and unpaid unless separately authorized.
