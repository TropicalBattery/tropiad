-- Phase 1: extend ads.product_photos for inventory-linked product image library.
-- Additive / backward-compatible. Do NOT apply to production until authorized.

alter table ads.product_photos
  add column if not exists sku text,
  add column if not exists original_storage_path text,
  add column if not exists original_filename text,
  add column if not exists optimized_storage_path text,
  add column if not exists thumbnail_storage_path text,
  add column if not exists optimized_url text,
  add column if not exists thumbnail_url text,
  add column if not exists width integer,
  add column if not exists height integer,
  add column if not exists mime_type text,
  add column if not exists has_transparency boolean,
  add column if not exists checksum text,
  add column if not exists match_status text not null default 'unmatched',
  add column if not exists match_method text,
  add column if not exists match_confidence text,
  add column if not exists suggested_sku text,
  add column if not exists alternative_skus jsonb not null default '[]'::jsonb,
  add column if not exists match_notes text,
  add column if not exists confirmed_at timestamptz,
  add column if not exists confirmed_by_email text,
  add column if not exists role text not null default 'alternate',
  add column if not exists sort_order integer not null default 0,
  add column if not exists processing_status text not null default 'pending',
  add column if not exists processing_error text,
  add column if not exists processed_at timestamptz,
  add column if not exists updated_at timestamptz not null default now();

comment on column ads.product_photos.sku is
  'Confirmed inventory SKU from public.products (Tropical Battery tenant). Null until confirmed.';
comment on column ads.product_photos.original_storage_path is
  'Canonical brand-assets object path for the original photograph.';
comment on column ads.product_photos.match_status is
  'unmatched | ambiguous | suggested | confirmed | rejected';
comment on column ads.product_photos.role is
  'primary | alternate | detail';
comment on column ads.product_photos.processing_status is
  'pending | processing | ready | error';

-- One registration per company + original path + SKU (allows same photo reused across SKUs).
create unique index if not exists uniq_product_photos_company_path_sku
  on ads.product_photos (
    company_id,
    original_storage_path,
    coalesce(sku, '')
  )
  where original_storage_path is not null;

-- Unregistered originals (no SKU yet): one row per storage path.
create unique index if not exists uniq_product_photos_company_path_unmatched
  on ads.product_photos (company_id, original_storage_path)
  where original_storage_path is not null and sku is null;

-- At most one active primary image per confirmed SKU.
create unique index if not exists uniq_product_photos_one_active_primary_per_sku
  on ads.product_photos (company_id, sku)
  where role = 'primary'
    and active = true
    and sku is not null
    and match_status = 'confirmed';

create index if not exists idx_product_photos_company_sku
  on ads.product_photos (company_id, sku);

create index if not exists idx_product_photos_company_match_status
  on ads.product_photos (company_id, match_status);

create index if not exists idx_product_photos_company_processing
  on ads.product_photos (company_id, processing_status);

create index if not exists idx_product_photos_checksum
  on ads.product_photos (company_id, checksum)
  where checksum is not null;

-- Sync run / resume cursor for bounded batch processing.
create table if not exists ads.product_photo_sync_runs (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references ads.companies(id) on delete cascade,
  status text not null default 'pending',
  mode text not null default 'storage_sync',
  cursor_path text,
  batch_size integer not null default 5,
  discovered_count integer not null default 0,
  registered_count integer not null default 0,
  processed_count integer not null default 0,
  matched_count integer not null default 0,
  ambiguous_count integer not null default 0,
  unmatched_count integer not null default 0,
  error_count integer not null default 0,
  stats jsonb not null default '{}'::jsonb,
  last_error text,
  started_at timestamptz,
  completed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_product_photo_sync_runs_company_status
  on ads.product_photo_sync_runs (company_id, status, created_at desc);

comment on table ads.product_photo_sync_runs is
  'Bounded product-photo storage sync progress. Safe to resume after interruption.';
