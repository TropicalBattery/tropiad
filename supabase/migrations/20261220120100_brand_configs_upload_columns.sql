-- Brand kit upload columns. ads schema only, additive, idempotent.
-- All columns nullable with no default; safe on existing rows (no backfill).

ALTER TABLE ads.brand_configs
  ADD COLUMN IF NOT EXISTS brand_voice_doc_path text,
  ADD COLUMN IF NOT EXISTS brand_voice_doc_filename text,
  ADD COLUMN IF NOT EXISTS visual_reference_images jsonb;

COMMENT ON COLUMN ads.brand_configs.brand_voice_doc_path IS
  'Storage path (brand-assets bucket) of the uploaded brand voice document.';

COMMENT ON COLUMN ads.brand_configs.brand_voice_doc_filename IS
  'Original filename of the uploaded brand voice document.';

COMMENT ON COLUMN ads.brand_configs.visual_reference_images IS
  'JSON array of uploaded visual reference images: [{"path": text, "filename": text}, ...]. Paths are in the brand-assets bucket.';
