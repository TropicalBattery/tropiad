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
