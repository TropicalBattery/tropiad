-- Phase 3 consolidated additive migration (DO NOT auto-apply).
-- Manual execution: run this entire script as one transaction.
-- Depends on existing ads.posts / ads.content_runs. Does not re-run Phase 1/2 DDL.
-- Browser/anon remain denied. service_role receives explicit DML grants.

BEGIN;

-- ---------------------------------------------------------------------------
-- Shared updated_at maintenance
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION ads.touch_updated_at()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;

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
  'When publication was explicitly authorized (distinct from Gate 2 creative approval). Historical published rows are not backfilled with a manufactured timestamp.';
COMMENT ON COLUMN ads.posts.publish_authorized_by IS
  'Auth user id that authorized publication.';
COMMENT ON COLUMN ads.posts.publication_authorization_status IS
  'none | authorized | scheduled | published';
COMMENT ON COLUMN ads.posts.archived_at IS
  'Soft-archive timestamp; non-destructive. Production workers must exclude archived rows.';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint c
    JOIN pg_class t ON c.conrelid = t.oid
    JOIN pg_namespace n ON t.relnamespace = n.oid
    WHERE n.nspname = 'ads'
      AND t.relname = 'posts'
      AND c.conname = 'posts_publish_authorized_by_fkey'
  ) THEN
    ALTER TABLE ads.posts
      ADD CONSTRAINT posts_publish_authorized_by_fkey
      FOREIGN KEY (publish_authorized_by) REFERENCES auth.users(id)
      ON DELETE SET NULL;
  END IF;
EXCEPTION
  WHEN undefined_table THEN
    RAISE NOTICE 'auth.users unavailable — skipped publish_authorized_by FK';
  WHEN duplicate_object THEN
    NULL;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint c
    JOIN pg_class t ON c.conrelid = t.oid
    JOIN pg_namespace n ON t.relnamespace = n.oid
    WHERE n.nspname = 'ads'
      AND t.relname = 'posts'
      AND c.conname = 'posts_archived_by_fkey'
  ) THEN
    ALTER TABLE ads.posts
      ADD CONSTRAINT posts_archived_by_fkey
      FOREIGN KEY (archived_by) REFERENCES auth.users(id)
      ON DELETE SET NULL;
  END IF;
EXCEPTION
  WHEN undefined_table THEN
    RAISE NOTICE 'auth.users unavailable — skipped archived_by FK';
  WHEN duplicate_object THEN
    NULL;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint c
    JOIN pg_class t ON c.conrelid = t.oid
    JOIN pg_namespace n ON t.relnamespace = n.oid
    WHERE n.nspname = 'ads'
      AND t.relname = 'posts'
      AND c.conname = 'posts_publication_authorization_status_check'
  ) THEN
    ALTER TABLE ads.posts
      ADD CONSTRAINT posts_publication_authorization_status_check
      CHECK (
        publication_authorization_status IS NULL
        OR publication_authorization_status IN (
          'none', 'authorized', 'scheduled', 'published'
        )
      );
  END IF;
EXCEPTION
  WHEN duplicate_object THEN
    NULL;
END $$;

-- Status only. Do not invent publish_authorized_at for historical publishes.
UPDATE ads.posts
SET publication_authorization_status = 'published'
WHERE pipeline_stage = 'published'
  AND (publication_authorization_status IS NULL OR publication_authorization_status = '');

CREATE INDEX IF NOT EXISTS posts_archived_at_idx
  ON ads.posts (archived_at)
  WHERE archived_at IS NOT NULL;

-- ---------------------------------------------------------------------------
-- 3D Carousel slides
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS ads.carousel_slides (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  post_id uuid NOT NULL REFERENCES ads.posts(id) ON DELETE CASCADE,
  company_id uuid NOT NULL REFERENCES ads.companies(id) ON DELETE CASCADE,
  slide_index integer NOT NULL CHECK (slide_index >= 0),
  role text NOT NULL DEFAULT 'body'
    CHECK (role IN ('intro', 'body', 'cta')),
  headline text NULL,
  supporting_text text NULL,
  cta_text text NULL,
  image_url text NULL,
  storage_path text NULL,
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'producing', 'ready', 'failed')),
  error_message text NULL,
  media_provider text NULL,
  generation_attempts integer NOT NULL DEFAULT 0
    CHECK (generation_attempts >= 0),
  creative_instructions text NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (post_id, slide_index)
);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint c
    JOIN pg_class t ON c.conrelid = t.oid
    JOIN pg_namespace n ON t.relnamespace = n.oid
    WHERE n.nspname = 'ads'
      AND t.relname = 'carousel_slides'
      AND c.conname = 'carousel_slides_role_check'
  ) THEN
    ALTER TABLE ads.carousel_slides
      ADD CONSTRAINT carousel_slides_role_check
      CHECK (role IN ('intro', 'body', 'cta'));
  END IF;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint c
    JOIN pg_class t ON c.conrelid = t.oid
    JOIN pg_namespace n ON t.relnamespace = n.oid
    WHERE n.nspname = 'ads'
      AND t.relname = 'carousel_slides'
      AND c.conname = 'carousel_slides_status_check'
  ) THEN
    ALTER TABLE ads.carousel_slides
      ADD CONSTRAINT carousel_slides_status_check
      CHECK (status IN ('pending', 'producing', 'ready', 'failed'));
  END IF;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint c
    JOIN pg_class t ON c.conrelid = t.oid
    JOIN pg_namespace n ON t.relnamespace = n.oid
    WHERE n.nspname = 'ads'
      AND t.relname = 'carousel_slides'
      AND c.conname = 'carousel_slides_generation_attempts_check'
  ) THEN
    ALTER TABLE ads.carousel_slides
      ADD CONSTRAINT carousel_slides_generation_attempts_check
      CHECK (generation_attempts >= 0);
  END IF;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- UNIQUE (post_id, slide_index) already indexes post_id as its leading column.
DROP INDEX IF EXISTS ads.carousel_slides_post_id_idx;

CREATE INDEX IF NOT EXISTS carousel_slides_company_status_idx
  ON ads.carousel_slides (company_id, status);

ALTER TABLE ads.posts
  ADD COLUMN IF NOT EXISTS carousel_document jsonb NULL;

COMMENT ON COLUMN ads.posts.carousel_document IS
  'Validated structured carousel brief (slide count, roles, copy).';

CREATE OR REPLACE FUNCTION ads.carousel_slides_match_post_company()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  parent_company uuid;
BEGIN
  SELECT company_id INTO parent_company
  FROM ads.posts
  WHERE id = NEW.post_id;

  IF parent_company IS NULL THEN
    RAISE EXCEPTION 'carousel_slides.post_id % not found', NEW.post_id;
  END IF;

  IF NEW.company_id IS DISTINCT FROM parent_company THEN
    RAISE EXCEPTION
      'carousel_slides.company_id (%) must match posts.company_id (%)',
      NEW.company_id, parent_company;
  END IF;

  NEW.updated_at = now();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_carousel_slides_match_post_company ON ads.carousel_slides;
CREATE TRIGGER trg_carousel_slides_match_post_company
  BEFORE INSERT OR UPDATE OF post_id, company_id
  ON ads.carousel_slides
  FOR EACH ROW
  EXECUTE PROCEDURE ads.carousel_slides_match_post_company();

DROP TRIGGER IF EXISTS trg_carousel_slides_touch_updated_at ON ads.carousel_slides;
CREATE TRIGGER trg_carousel_slides_touch_updated_at
  BEFORE UPDATE ON ads.carousel_slides
  FOR EACH ROW
  EXECUTE PROCEDURE ads.touch_updated_at();

ALTER TABLE ads.carousel_slides ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE ads.carousel_slides FROM PUBLIC;
REVOKE ALL ON TABLE ads.carousel_slides FROM anon;
REVOKE ALL ON TABLE ads.carousel_slides FROM authenticated;

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE ads.carousel_slides TO service_role;

DROP POLICY IF EXISTS carousel_slides_no_anon ON ads.carousel_slides;
CREATE POLICY carousel_slides_no_anon
  ON ads.carousel_slides
  FOR ALL
  TO anon
  USING (false)
  WITH CHECK (false);

DROP POLICY IF EXISTS carousel_slides_no_authenticated ON ads.carousel_slides;
CREATE POLICY carousel_slides_no_authenticated
  ON ads.carousel_slides
  FOR ALL
  TO authenticated
  USING (false)
  WITH CHECK (false);

-- ---------------------------------------------------------------------------
-- 3C Production error classification
-- ---------------------------------------------------------------------------
ALTER TABLE ads.posts
  ADD COLUMN IF NOT EXISTS error_code text NULL;

COMMENT ON COLUMN ads.posts.error_code IS
  'Stable production error classification for recovery UX.';

-- ---------------------------------------------------------------------------
-- Programmatic video storyboard + durable V3 jobs
-- ---------------------------------------------------------------------------
ALTER TABLE ads.posts
  ADD COLUMN IF NOT EXISTS video_storyboard jsonb NULL;

COMMENT ON COLUMN ads.posts.video_storyboard IS
  'Validated programmatic video storyboard (V2 layers). Rendered by Video Engine V3 when enabled.';

CREATE TABLE IF NOT EXISTS ads.video_render_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  post_id uuid NOT NULL REFERENCES ads.posts(id) ON DELETE CASCADE,
  company_id uuid NOT NULL REFERENCES ads.companies(id) ON DELETE CASCADE,
  state text NOT NULL DEFAULT 'pending'
    CHECK (state IN (
      'pending', 'composing_scenes', 'rendering', 'validating',
      'uploading', 'ready', 'failed'
    )),
  storyboard jsonb NOT NULL,
  output_storage_path text NULL,
  thumb_storage_path text NULL,
  error_message text NULL,
  metrics jsonb NULL,
  engine text NOT NULL DEFAULT 'v3',
  attempt_count integer NOT NULL DEFAULT 0
    CHECK (attempt_count >= 0),
  lease_expires_at timestamptz NULL,
  lease_token uuid NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE ads.video_render_jobs
  ADD COLUMN IF NOT EXISTS engine text NOT NULL DEFAULT 'v3';

ALTER TABLE ads.video_render_jobs
  ADD COLUMN IF NOT EXISTS attempt_count integer NOT NULL DEFAULT 0;

ALTER TABLE ads.video_render_jobs
  ADD COLUMN IF NOT EXISTS lease_expires_at timestamptz NULL;

ALTER TABLE ads.video_render_jobs
  ADD COLUMN IF NOT EXISTS lease_token uuid NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint c
    JOIN pg_class t ON c.conrelid = t.oid
    JOIN pg_namespace n ON t.relnamespace = n.oid
    WHERE n.nspname = 'ads'
      AND t.relname = 'video_render_jobs'
      AND c.conname = 'video_render_jobs_attempt_count_check'
  ) THEN
    ALTER TABLE ads.video_render_jobs
      ADD CONSTRAINT video_render_jobs_attempt_count_check
      CHECK (attempt_count >= 0);
  END IF;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint c
    JOIN pg_class t ON c.conrelid = t.oid
    JOIN pg_namespace n ON t.relnamespace = n.oid
    WHERE n.nspname = 'ads'
      AND t.relname = 'video_render_jobs'
      AND c.conname = 'video_render_jobs_state_check'
  ) THEN
    ALTER TABLE ads.video_render_jobs
      ADD CONSTRAINT video_render_jobs_state_check
      CHECK (state IN (
        'pending', 'composing_scenes', 'rendering', 'validating',
        'uploading', 'ready', 'failed'
      ));
  END IF;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS video_render_jobs_one_active_per_post_idx
  ON ads.video_render_jobs (post_id)
  WHERE state NOT IN ('ready', 'failed');

-- Partial unique already covers active post lookups. Full post_id index is
-- still required for terminal-job history. Lease index supports reclaim scans.
CREATE INDEX IF NOT EXISTS video_render_jobs_post_id_idx
  ON ads.video_render_jobs (post_id);

CREATE INDEX IF NOT EXISTS video_render_jobs_company_state_idx
  ON ads.video_render_jobs (company_id, state);

CREATE INDEX IF NOT EXISTS video_render_jobs_lease_idx
  ON ads.video_render_jobs (lease_expires_at)
  WHERE lease_token IS NOT NULL AND state NOT IN ('ready', 'failed');

CREATE OR REPLACE FUNCTION ads.video_render_jobs_match_post_company()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  parent_company uuid;
BEGIN
  SELECT company_id INTO parent_company
  FROM ads.posts
  WHERE id = NEW.post_id;

  IF parent_company IS NULL THEN
    RAISE EXCEPTION 'video_render_jobs.post_id % not found', NEW.post_id;
  END IF;

  IF NEW.company_id IS DISTINCT FROM parent_company THEN
    RAISE EXCEPTION
      'video_render_jobs.company_id (%) must match posts.company_id (%)',
      NEW.company_id, parent_company;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_video_render_jobs_match_post_company ON ads.video_render_jobs;
CREATE TRIGGER trg_video_render_jobs_match_post_company
  BEFORE INSERT OR UPDATE OF post_id, company_id
  ON ads.video_render_jobs
  FOR EACH ROW
  EXECUTE PROCEDURE ads.video_render_jobs_match_post_company();

DROP TRIGGER IF EXISTS trg_video_render_jobs_touch_updated_at ON ads.video_render_jobs;
CREATE TRIGGER trg_video_render_jobs_touch_updated_at
  BEFORE UPDATE ON ads.video_render_jobs
  FOR EACH ROW
  EXECUTE PROCEDURE ads.touch_updated_at();

-- Atomic claim: only a pending, unleased job can be taken.
CREATE OR REPLACE FUNCTION ads.claim_video_render_job(
  p_job_id uuid,
  p_lease_token uuid,
  p_lease_seconds integer DEFAULT 180
)
RETURNS ads.video_render_jobs
LANGUAGE plpgsql
AS $$
DECLARE
  claimed ads.video_render_jobs;
BEGIN
  UPDATE ads.video_render_jobs
  SET
    state = 'composing_scenes',
    lease_token = p_lease_token,
    lease_expires_at = now() + make_interval(secs => GREATEST(p_lease_seconds, 30)),
    attempt_count = attempt_count + 1
  WHERE id = p_job_id
    AND state = 'pending'
    AND lease_token IS NULL
  RETURNING * INTO claimed;

  RETURN claimed;
END;
$$;

-- Atomic renewal: stale workers with a different token cannot extend the lease.
CREATE OR REPLACE FUNCTION ads.renew_video_render_job(
  p_job_id uuid,
  p_lease_token uuid,
  p_lease_seconds integer DEFAULT 180
)
RETURNS ads.video_render_jobs
LANGUAGE plpgsql
AS $$
DECLARE
  renewed ads.video_render_jobs;
BEGIN
  UPDATE ads.video_render_jobs
  SET lease_expires_at = now() + make_interval(secs => GREATEST(p_lease_seconds, 30))
  WHERE id = p_job_id
    AND lease_token = p_lease_token
    AND state NOT IN ('ready', 'failed')
  RETURNING * INTO renewed;

  RETURN renewed;
END;
$$;

-- Atomic completion / failure: only the current lease holder may finish the job.
CREATE OR REPLACE FUNCTION ads.finish_video_render_job(
  p_job_id uuid,
  p_lease_token uuid,
  p_state text,
  p_output_storage_path text DEFAULT NULL,
  p_thumb_storage_path text DEFAULT NULL,
  p_error_message text DEFAULT NULL,
  p_metrics jsonb DEFAULT NULL
)
RETURNS ads.video_render_jobs
LANGUAGE plpgsql
AS $$
DECLARE
  finished ads.video_render_jobs;
BEGIN
  IF p_state NOT IN ('ready', 'failed', 'rendering', 'validating', 'uploading', 'composing_scenes') THEN
    RAISE EXCEPTION 'unsupported video render job state %', p_state;
  END IF;

  UPDATE ads.video_render_jobs
  SET
    state = p_state,
    output_storage_path = COALESCE(p_output_storage_path, output_storage_path),
    thumb_storage_path = COALESCE(p_thumb_storage_path, thumb_storage_path),
    error_message = p_error_message,
    metrics = COALESCE(p_metrics, metrics),
    lease_expires_at = CASE
      WHEN p_state IN ('ready', 'failed') THEN NULL
      ELSE lease_expires_at
    END,
    lease_token = CASE
      WHEN p_state IN ('ready', 'failed') THEN NULL
      ELSE lease_token
    END
  WHERE id = p_job_id
    AND lease_token = p_lease_token
    AND state NOT IN ('ready', 'failed')
  RETURNING * INTO finished;

  RETURN finished;
END;
$$;

REVOKE ALL ON FUNCTION ads.claim_video_render_job(uuid, uuid, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION ads.renew_video_render_job(uuid, uuid, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION ads.finish_video_render_job(uuid, uuid, text, text, text, text, jsonb) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION ads.claim_video_render_job(uuid, uuid, integer) TO service_role;
GRANT EXECUTE ON FUNCTION ads.renew_video_render_job(uuid, uuid, integer) TO service_role;
GRANT EXECUTE ON FUNCTION ads.finish_video_render_job(uuid, uuid, text, text, text, text, jsonb) TO service_role;

ALTER TABLE ads.video_render_jobs ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE ads.video_render_jobs FROM PUBLIC;
REVOKE ALL ON TABLE ads.video_render_jobs FROM anon;
REVOKE ALL ON TABLE ads.video_render_jobs FROM authenticated;

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE ads.video_render_jobs TO service_role;

DROP POLICY IF EXISTS video_render_jobs_no_anon ON ads.video_render_jobs;
CREATE POLICY video_render_jobs_no_anon
  ON ads.video_render_jobs
  FOR ALL
  TO anon
  USING (false)
  WITH CHECK (false);

DROP POLICY IF EXISTS video_render_jobs_no_authenticated ON ads.video_render_jobs;
CREATE POLICY video_render_jobs_no_authenticated
  ON ads.video_render_jobs
  FOR ALL
  TO authenticated
  USING (false)
  WITH CHECK (false);

COMMIT;
