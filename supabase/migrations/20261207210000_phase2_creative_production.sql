-- Phase 2: Enhanced Creative Production (ADDITIVE ONLY — ads schema)
-- Do NOT apply automatically in agent workflows; review and execute manually.
--
-- Phase 1 migration note:
-- Local file stamp: 20261207140000_extend_product_photos_phase1.sql
-- Remote history may record a different version name/timestamp for the same
-- Phase 1 changes (e.g. 20261207194234_extend_product_photos_phase1).
-- Do not re-run Phase 1 DDL. This Phase 2 migration is independent.

alter table ads.posts
  add column if not exists creative_brief jsonb,
  add column if not exists production_mode text,
  add column if not exists creative_style text,
  add column if not exists aspect_ratio text;

comment on column ads.posts.creative_brief is
  'Optional structured creative brief from ideation (Phase 2). Human-readable concept remains in concept.';
comment on column ads.posts.production_mode is
  'template_based | protected_product | freeform_generation | premium_reference';
comment on column ads.posts.creative_style is
  'Creative direction label used for composition/layout selection.';
comment on column ads.posts.aspect_ratio is
  'Target still aspect ratio: 1:1 | 4:5 | 9:16 | 16:9 (default 1:1).';
