-- Brand voice document AI summary columns. ads schema only, additive, idempotent.
-- All columns nullable with no default; safe on existing rows (no backfill).

ALTER TABLE ads.brand_configs
  ADD COLUMN IF NOT EXISTS brand_voice_doc_summary text,
  ADD COLUMN IF NOT EXISTS brand_voice_doc_summary_status text,
  ADD COLUMN IF NOT EXISTS brand_voice_doc_summarized_at timestamptz;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'brand_configs_brand_voice_doc_summary_status_check'
      AND conrelid = 'ads.brand_configs'::regclass
  ) THEN
    ALTER TABLE ads.brand_configs
      ADD CONSTRAINT brand_configs_brand_voice_doc_summary_status_check
      CHECK (
        brand_voice_doc_summary_status IS NULL
        OR brand_voice_doc_summary_status IN ('pending', 'ready', 'failed')
      );
  END IF;
END
$$;

COMMENT ON COLUMN ads.brand_configs.brand_voice_doc_summary IS
  'Claude-generated copywriter guidance (<= ~250 words) summarized once from the uploaded brand voice document (PDF/TXT).';

COMMENT ON COLUMN ads.brand_configs.brand_voice_doc_summary_status IS
  'Summary status of the uploaded brand voice document: pending | ready | failed. NULL when no summary has been requested.';

COMMENT ON COLUMN ads.brand_configs.brand_voice_doc_summarized_at IS
  'When brand_voice_doc_summary was last generated successfully.';
