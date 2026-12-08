# Phase 3 — Local Acceptance Preparation

**Date:** 2026-12-08  
**Constraints observed:** no push, no deploy, no migration execution, no production mutations, no paid generation.  
**Local server:** http://localhost:3000 (running)

---

## 1. Database migration review

### Complete SQL — `supabase/migrations/20261208150000_phase3_consolidated.sql`

```sql
-- Phase 3 consolidated additive migration (DO NOT auto-apply).
-- Review and apply manually after local validation.
-- Depends on existing ads.posts / ads.content_runs. Does not re-run Phase 1/2 DDL.

-- ---------------------------------------------------------------------------
-- 3A.1 Explicit publishing authorization + archive
-- ---------------------------------------------------------------------------
ALTER TABLE ads.posts
  ADD COLUMN IF NOT EXISTS publish_authorized_at timestamptz NULL;

ALTER TABLE ads.posts
  ADD COLUMN IF NOT EXISTS publish_authorized_by uuid NULL;

ALTER TABLE ads.posts
  ADD COLUMN IF NOT EXISTS publication_authorization_status text NULL;

ALTER TABLE ads.posts
  ADD COLUMN IF NOT EXISTS archived_at timestamptz NULL;

ALTER TABLE ads.posts
  ADD COLUMN IF NOT EXISTS archived_by uuid NULL;

COMMENT ON COLUMN ads.posts.publish_authorized_at IS
  'When publication was explicitly authorized (distinct from Gate 2 creative approval).';
COMMENT ON COLUMN ads.posts.publish_authorized_by IS
  'Auth user id that authorized publication.';
COMMENT ON COLUMN ads.posts.publication_authorization_status IS
  'none | authorized | scheduled | published';
COMMENT ON COLUMN ads.posts.archived_at IS
  'Soft-archive timestamp; non-destructive.';

-- Backfill published rows only (safe historical).
UPDATE ads.posts
SET
  publication_authorization_status = 'published',
  publish_authorized_at = COALESCE(publish_authorized_at, published_at, scheduled_at, gate2_reviewed_at, updated_at)
WHERE pipeline_stage = 'published'
  AND (publication_authorization_status IS NULL OR publication_authorization_status = '');

-- ---------------------------------------------------------------------------
-- 3D Carousel slides
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS ads.carousel_slides (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  post_id uuid NOT NULL REFERENCES ads.posts(id) ON DELETE CASCADE,
  company_id uuid NOT NULL REFERENCES ads.companies(id) ON DELETE CASCADE,
  slide_index integer NOT NULL CHECK (slide_index >= 0),
  role text NOT NULL DEFAULT 'body', -- intro | body | cta
  headline text NULL,
  supporting_text text NULL,
  cta_text text NULL,
  image_url text NULL,
  storage_path text NULL,
  status text NOT NULL DEFAULT 'pending', -- pending | producing | ready | failed
  error_message text NULL,
  media_provider text NULL,
  generation_attempts integer NOT NULL DEFAULT 0,
  creative_instructions text NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (post_id, slide_index)
);

CREATE INDEX IF NOT EXISTS carousel_slides_post_id_idx
  ON ads.carousel_slides (post_id);

CREATE INDEX IF NOT EXISTS carousel_slides_company_status_idx
  ON ads.carousel_slides (company_id, status);

ALTER TABLE ads.posts
  ADD COLUMN IF NOT EXISTS carousel_document jsonb NULL;

COMMENT ON COLUMN ads.posts.carousel_document IS
  'Validated structured carousel brief (slide count, roles, copy).';

-- ---------------------------------------------------------------------------
-- 3C Production error classification (optional durable code)
-- ---------------------------------------------------------------------------
ALTER TABLE ads.posts
  ADD COLUMN IF NOT EXISTS error_code text NULL;

COMMENT ON COLUMN ads.posts.error_code IS
  'Stable production error classification for recovery UX.';
```

### Object-by-object explanation

| Object | Kind | Purpose |
|--------|------|---------|
| `ads.posts.publish_authorized_at` | column `timestamptz NULL` | Durable “authorized to publish” timestamp, distinct from Gate 2 creative approval |
| `ads.posts.publish_authorized_by` | column `uuid NULL` | Auth user id that authorized publication |
| `ads.posts.publication_authorization_status` | column `text NULL` | Intended values: `none` \| `authorized` \| `scheduled` \| `published` (application-enforced; no DB CHECK) |
| `ads.posts.archived_at` | column `timestamptz NULL` | Soft-archive; non-destructive |
| `ads.posts.archived_by` | column `uuid NULL` | Who archived |
| Backfill `UPDATE` | DML | Only rows with `pipeline_stage = 'published'`; sets status=`published` and fills `publish_authorized_at` from existing timestamps. Does **not** touch unpublished historical production |
| `ads.carousel_slides` | **new table** | Per-slide durable state for multi-image carousels |
| `carousel_slides.id` | PK uuid | Row identity |
| `carousel_slides.post_id` | FK → `ads.posts(id)` ON DELETE CASCADE | Slide belongs to post |
| `carousel_slides.company_id` | FK → `ads.companies(id)` ON DELETE CASCADE | Tenant scoping |
| `carousel_slides.slide_index` | int ≥ 0 + UNIQUE(post_id, slide_index) | Order within carousel |
| `carousel_slides.role` | text default `body` | intro \| body \| cta (app convention) |
| `carousel_slides.headline` / `supporting_text` / `cta_text` | text nullable | Slide copy |
| `carousel_slides.image_url` / `storage_path` | text nullable | Media reference |
| `carousel_slides.status` | text default `pending` | pending \| producing \| ready \| failed |
| `carousel_slides.error_message` | text nullable | Failure detail |
| `carousel_slides.media_provider` | text nullable | Attribution (e.g. programmatic-carousel) |
| `carousel_slides.generation_attempts` | int default 0 | Retry accounting |
| `carousel_slides.creative_instructions` | text nullable | Slide-specific brief |
| `carousel_slides.created_at` / `updated_at` | timestamptz | Audit |
| `carousel_slides_post_id_idx` | index | Lookup by post |
| `carousel_slides_company_status_idx` | index | Company + status ops |
| `ads.posts.carousel_document` | jsonb NULL | Structured carousel brief + optional `slideUrls` |
| `ads.posts.error_code` | text NULL | Stable production error class for recovery UX |

### RLS policies
**None introduced.** This migration adds no `ENABLE ROW LEVEL SECURITY`, no `CREATE POLICY`, and no grants. Existing Phase 2 RLS posture is unchanged. Privileged app writes continue via service-role admin client with server-side membership checks.

### Backward compatibility with deployed Phase 2 (shared DB)
- All column adds use `IF NOT EXISTS` / nullable → Phase 2 code that does not reference these columns continues to work.
- New table is unused by Phase 2 → no impact until carousel feature flag + new code path.
- Soft-fail already present in Phase 3 code when columns/table missing (`error_code`, `carousel_document`, `carousel_slides`, publish-auth fields).
- Backfill is limited to **already published** rows only.
- Optional earlier file `20261208120000_phase3a_publish_authorization_optional.sql` only adds `publish_authorized_at`; consolidated migration overlaps safely with `IF NOT EXISTS`.
- **Do not apply yet** until you choose controlled testing; applying is additive and should not break Phase 2, but durable publish-auth/archive/carousel persistence only become fully active after apply.

---

## 2. Content Workspace visual review

### Server
http://localhost:3000 is running.

### Exact navigation (signed-in marketing/approver)

1. **New Content Workspace**  
   Open http://localhost:3000/dashboard/tropical-battery/approve  
   (route retained; page is the Content Workspace)

2. **All active content**  
   Status chip **All active** (default). Shows non-published, non-archived items across weeks.

3. **Needs attention**  
   Click **Needs attention**. Expect failed / interrupted / ambiguous-generation posts (the historical failed videos).

4. **Waiting and interrupted production**  
   - Stuck `visual` / demo-paused items → **Waiting**  
   - Failed provider / fetch → **Needs attention**  
   Filter **Waiting** if present in summary chips; otherwise open **All active** and inspect status badges.

5. **List and grid views**  
   Toolbar icons: Grid (default) / List.

6. **Content details**  
   Click a card → right-hand detail drawer (concept, caption, media, actions).

7. **Search and filtering**  
   Search box; type dropdown (Image/Video/Carousel); optional week; **Show archived**.

8. **Creative approval**  
   On ready items: **Approve creative** (Gate 2). Does **not** publish. Approvers then **Authorize publication**.

9. **Archive and restore**  
   Drawer → **Archive** (confirm). Toggle **Show archived** to find again. Durable `archived_at` requires migration; until then archive API may soft-fail column writes depending on DB state.

10. **Carousel preview**  
    Open a Carousel post with `carousel_document.slideUrls` (or fixture) → detail media uses prev/next + thumbnails.

**Fixture-only UI (no auth):** http://localhost:3000/phase3-preview/workspace  
Requires `PHASE3_UI_PREVIEW=1` in local `.env.local` (dev only).

### Screenshots
| File | Mode |
|------|------|
| `reports/phase3-acceptance/workspace-light.png` | Light grid |
| `reports/phase3-acceptance/workspace-dark.png` | Dark grid |
| `reports/phase3-acceptance/workspace-list-dark.png` | Dark list |

### Reconciliation of eight historical production items

Read-only SQL against Inventory Management project (`qunnxsxeevoeflqfrzwz`), 2026-12-08 acceptance prep. **All 8 rows still present. None deleted. No Phase 3 acceptance retries executed against them.**

| # | Post ID | Type | Stage | Media | Attempts | Expected UX status |
|---|---------|------|-------|-------|----------|--------------------|
| 1 | `011080dc-8883-4033-9d5e-d5c8232d26b3` | Video | failed | none | 2 | Needs attention |
| 2 | `511b6016-5e30-4ccb-95de-ff0e1db4a939` | Carousel | ideation | none | 1 | Waiting |
| 3 | `1ceee55b-0b2d-4999-bb9b-9f734f12b4a9` | Video | failed | none | 2 | Needs attention |
| 4 | `02d33d34-9549-42ee-b374-aec70b2b0e59` | Video | visual | none | 1 | Waiting |
| 5 | `90764ac1-21ef-401c-bb3d-e736af3b53da` | Video | visual | none | 1 | Waiting |
| 6 | `82442945-7ddd-4a1e-8e1f-3ef7c0fecdf6` | Video | visual | none | 1 | Waiting |
| 7 | `ed9b5c23-b0e7-40f5-9765-972a7a918b65` | Video | failed | none | 1 | Needs attention |
| 8 | `ccf15777-285a-45af-a022-8f05fa47734c` | Video | failed | none | 2 | Needs attention |

`archived_at` is null on all eight. Workspace default **All active** surfaces them without cycle switching.

---

## 3. Security verification — automated tests

### Results (this session)
```
Test Files  22 passed (22)
Tests       133 passed (133)
Exit code   0
Log         reports/phase3-acceptance-tests.log
```

Phase 3–focused suites include (among others):  
`require-post-access`, `publish-authorization`, `generation-claim`, `webhook-verify`, `demo-mode`, `permissions`/`capabilities`, `content/status`, `content/workspace`, `production/errors`, `production/progress`, carousel document/compose.

### Confirmations

| Control | Status | Notes |
|---------|--------|-------|
| Authentication + role enforcement | Covered | Unauthenticated / non-marketing-approver → 401 |
| Company membership verification | Covered | Requires `companyId` + `companySlug` + membership; not ID string match alone |
| Cross-company protection | Covered | Foreign `company_id` post → 403 after membership |
| Webhook authentication | Covered | HMAC-SHA256 `X-Zernio-Signature`; missing secret → **503**; bad sig → **401** |
| Publishing authorization | Covered | Gate 2 ≠ publish; authorize route + permission matrix (approver only) |
| Durable generation claims | Covered | Claim tokens; provider op preserved |
| Ambiguous submission recovery | Covered | Ambiguous tokens block re-claim until explicit clear/retry |

### Dependencies not fully active without config/migration

| Dependency | Effect if missing |
|------------|-------------------|
| Migration not applied | Publish-auth / archive / error_code / carousel_slides soft-fallback; publish still uses transitional `scheduled_at` |
| `ZERNIO_WEBHOOK_SECRET` unset in env | Webhook rejects all deliveries (503) — safe fail-closed |
| Demo mode on | Cron advance, paid retries, publish blocked by design |
| `CREATIVE_VIDEO_ENABLED` / `CREATIVE_CAROUSEL_ENABLED` default false | Video/carousel production paths gated |

---

## 4. Carousel acceptance preparation (cost-free)

**Script:** `scripts/phase3-carousel-acceptance.ts`  
**Artifacts:** `reports/phase3-acceptance/carousel/`

Demonstrated locally (Sharp/SVG only, no paid AI):

| Step | Result |
|------|--------|
| 5-slide branded document | intro + 3 body + cta |
| Individual artwork | `slide-0-intro.jpg` … `slide-4-cta.jpg` |
| Consistent branding | Tropical Battery + `#C8102E` accent |
| Ordering | index 0→4 in `manifest.json` |
| Failed-slide simulation | index 3 failed; ready-check rejected incomplete carousel |
| Individual retry | `slide-3-body-retried.jpg` only |
| Preservation | Successful slide buffers unchanged after retry (hash/head check) |

Re-run: `npx tsx scripts/phase3-carousel-acceptance.ts`

---

## 5. Cost-free programmatic video — architecture recommendation

### Verdict
A **reliable zero-additional-cost video path is feasible for local Windows production**, and **conditionally feasible on Vercel only for short clips** if FFmpeg is carefully packaged. It is **not** a drop-in replacement for Veo inside the current Hobby request path without durable async design.

**Recommendation before implementation:** do **not** ship FFmpeg inside every Next.js route yet. Prefer:

1. **Phase A (local / offline worker):** Windows/Node job that builds MP4 from existing product photos + Cloudflare stills already in storage + SVG/text overlays + Ken Burns (`zoompan`) + xfade transitions + brand mark. Output uploads to `post-media`.  
2. **Phase B (optional Vercel):** dedicated route with `ffmpeg-static`, `serverExternalPackages`, `outputFileTracingIncludes`, short duration (≤8–12s), 720p, preset `veryfast`, assets read from HTTPS URLs (not request body), then upload result.  
3. Keep `CREATIVE_VIDEO_ENABLED=false` until Phase A is validated on sample Tropical Battery assets.

### Assessment matrix

| Factor | Finding |
|--------|---------|
| Local Windows | Feasible: install FFmpeg or use `ffmpeg-static` win binary; Sharp already available for still prep |
| Vercel Linux | Feasible with Linux static binary (~70–80 MB); must include in function tracing |
| Binary size | Fits under 250 MB uncompressed function limit if the rest of the bundle stays lean |
| Memory | Hobby 2 GB; Ken Burns 720p short clips typically OK; raise on Pro if needed |
| Duration limits | Hobby Fluid up to ~300s; still prefer async job + poll for reliability (same lesson as Creatomate) |
| `/tmp` | ≤500 MB — stream from storage URLs; delete temps |
| Request body | 4.5 MB — never upload video through the function; pass storage keys |
| Licensing | FFmpeg LGPL 2.1+ (avoid GPL-only builds / libx264 GPL pitfalls; prefer LGPL build + patent awareness for H.264 distribution) |
| Extra opex | **$0** new subscriptions if using existing storage + local/Vercel compute already paid |
| Alternatives | Pure Sharp frame-sequence is poor for video; Remotion/Creatomate add cost or complexity; stick to FFmpeg for zero-extra-cost |

### Required infrastructure (no new purchases)
- Existing Supabase Storage (`post-media`)
- Existing product photos / Cloudflare stills already generated
- Brand assets already in repo
- Durable post fields already used for video (`video_url`, claim/ambiguous tokens, branding stage)
- Optional: local script or single cron-polled “render queue” table later (additive migration if implemented)

### Explicit non-goals for Phase 3 close
- No paid Omni/Veo enablement
- No Creatomate expansion until duration mismatch solved via async poll
- No Creative Studio

---

## Restrictions checklist
- [x] No GitHub push  
- [x] No Vercel deploy  
- [x] No migration execution  
- [x] No production data changes / no historical deletion  
- [x] No chargeable generation  
- [x] Local app kept available for review  
