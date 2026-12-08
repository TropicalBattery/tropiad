-- Phase 3A optional additive migration (DO NOT auto-apply without review).
--
-- Publishing authorization is currently encoded using existing columns:
--   gate2_status = 'approved'  → creative approved
--   scheduled_at IS NOT NULL    → publication explicitly authorized / scheduled
--   zernio_post_id / pipeline_stage = 'published' → already published
--
-- This migration adds an explicit timestamp for clearer auditing and future
-- Content Workspace filters. Safe to apply after code deploy; application
-- remains compatible if the column is absent (code does not require it yet).

ALTER TABLE ads.posts
  ADD COLUMN IF NOT EXISTS publish_authorized_at timestamptz NULL;

COMMENT ON COLUMN ads.posts.publish_authorized_at IS
  'Set when publication is explicitly authorized. Distinct from gate2 creative approval.';

-- Optional backfill for already-published historical rows only:
-- UPDATE ads.posts
-- SET publish_authorized_at = COALESCE(published_at, scheduled_at, gate2_reviewed_at, updated_at)
-- WHERE pipeline_stage = 'published'
--   AND publish_authorized_at IS NULL;
