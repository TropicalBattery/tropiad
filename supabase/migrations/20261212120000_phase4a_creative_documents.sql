-- Phase 4A: Creative Center document foundation (ADDITIVE ONLY).
-- DO NOT auto-apply. Review and execute manually.
-- Does not alter ads.posts artwork columns, campaign workflows, or existing rows.
-- posts.creative_document_id is intentionally omitted: documents.post_id is enough
-- for optional linkage without changing the live advertisement contract.
-- Browser/anon remain denied. Application APIs enforce company membership;
-- service_role receives explicit DML grants, matching Phase 3 ads tables.
--
-- Integrity corrections:
--   * Creative Center uses ads.creative_center_touch_updated_at(); the shared
--     ads.touch_updated_at() function is not replaced.
--   * Version history is immutable. Documents archive instead of hard delete.
--   * Foreign keys RESTRICT history wipes and avoid ON DELETE SET NULL updates
--     against immutable creative_versions rows.
--   * Every substantive document update, including lifecycle transitions, must
--     increment revision by exactly 1.
--   * submitted_version_id must reference a submitted version of the same
--     document and company. Phase 4C submission APIs are not implemented here.
-- Repeatable: safe to re-apply against a database that already received the
-- original Phase 4A objects.

BEGIN;

-- ---------------------------------------------------------------------------
-- Creative Center updated_at helper (does not replace ads.touch_updated_at)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION ads.creative_center_touch_updated_at()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;

COMMENT ON FUNCTION ads.creative_center_touch_updated_at() IS
  'Creative Center updated_at stamp. Independent of the shared ads.touch_updated_at() helper.';

-- ---------------------------------------------------------------------------
-- Working drafts
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS ads.creative_documents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES ads.companies(id) ON DELETE RESTRICT,
  post_id uuid NULL REFERENCES ads.posts(id) ON DELETE RESTRICT,
  schema_version integer NOT NULL DEFAULT 1,
  kind text NOT NULL DEFAULT 'still',
  status text NOT NULL DEFAULT 'draft',
  revision integer NOT NULL DEFAULT 1,
  layout_id text NOT NULL,
  aspect_ratio text NOT NULL,
  production_mode text NOT NULL,
  creative_style text NULL,
  document jsonb NOT NULL,
  submitted_version_id uuid NULL,
  created_by uuid NULL,
  updated_by uuid NULL,
  submitted_at timestamptz NULL,
  submitted_by uuid NULL,
  archived_at timestamptz NULL,
  archived_by uuid NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT creative_documents_schema_version_chk CHECK (schema_version = 1),
  CONSTRAINT creative_documents_kind_chk CHECK (kind = 'still'),
  CONSTRAINT creative_documents_status_chk CHECK (status IN ('draft', 'submitted', 'archived')),
  CONSTRAINT creative_documents_revision_chk CHECK (revision >= 1),
  CONSTRAINT creative_documents_aspect_chk CHECK (aspect_ratio IN ('1:1', '4:5', '9:16', '16:9')),
  CONSTRAINT creative_documents_layout_chk CHECK (
    layout_id IN (
      'product_spotlight',
      'retail_promotion',
      'educational_graphic',
      'technical_highlight',
      'lifestyle_awareness',
      'seasonal_campaign'
    )
  ),
  CONSTRAINT creative_documents_mode_chk CHECK (
    production_mode IN (
      'template_based',
      'protected_product',
      'freeform_generation',
      'premium_reference'
    )
  ),
  CONSTRAINT creative_documents_submission_chk CHECK (
    (status <> 'draft' OR submitted_version_id IS NULL)
    AND (status <> 'submitted' OR submitted_version_id IS NOT NULL)
  )
);

COMMENT ON TABLE ads.creative_documents IS
  'Editable CreativeDocument v1 working drafts. Live ads.posts artwork is not replaced until a validated version is explicitly submitted.';
COMMENT ON COLUMN ads.creative_documents.document IS
  'Provider-independent CreativeDocument JSON. Konva stage snapshots are not stored here.';
COMMENT ON COLUMN ads.creative_documents.revision IS
  'Optimistic concurrency token. Every substantive update, including lifecycle transitions, must increment revision by 1.';
COMMENT ON COLUMN ads.creative_documents.post_id IS
  'Optional link to an existing advertisement. Import and draft edits must not mutate posts.image_url. Hard-deleting a linked post is restricted while a draft references it.';
COMMENT ON COLUMN ads.creative_documents.submitted_version_id IS
  'Must reference an immutable submitted creative_versions row for the same document and company. Working drafts keep this null.';

CREATE INDEX IF NOT EXISTS creative_documents_company_status_idx
  ON ads.creative_documents (company_id, status, updated_at DESC);
CREATE INDEX IF NOT EXISTS creative_documents_post_idx
  ON ads.creative_documents (post_id)
  WHERE post_id IS NOT NULL;

-- ---------------------------------------------------------------------------
-- Immutable submitted / checkpoint versions
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS ads.creative_versions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  document_id uuid NOT NULL REFERENCES ads.creative_documents(id) ON DELETE RESTRICT,
  company_id uuid NOT NULL REFERENCES ads.companies(id) ON DELETE RESTRICT,
  post_id uuid NULL REFERENCES ads.posts(id) ON DELETE RESTRICT,
  revision integer NOT NULL,
  schema_version integer NOT NULL DEFAULT 1,
  document jsonb NOT NULL,
  preview_storage_path text NULL,
  final_storage_path text NULL,
  validation jsonb NOT NULL DEFAULT '{}'::jsonb,
  submitted boolean NOT NULL DEFAULT false,
  created_by uuid NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT creative_versions_revision_chk CHECK (revision >= 1),
  CONSTRAINT creative_versions_schema_chk CHECK (schema_version = 1),
  CONSTRAINT creative_versions_document_revision_uid UNIQUE (document_id, revision)
);

COMMENT ON TABLE ads.creative_versions IS
  'Immutable CreativeDocument snapshots. Submitted artwork is stored here separately from the working draft. Ordinary DELETE is not granted.';
COMMENT ON COLUMN ads.creative_versions.final_storage_path IS
  'Versioned post-media path. Replacement artwork is not promoted to posts.image_url until render, validation, and explicit submit succeed.';
COMMENT ON COLUMN ads.creative_versions.post_id IS
  'Optional advertisement link. ON DELETE RESTRICT so post removal cannot UPDATE immutable version rows.';

CREATE INDEX IF NOT EXISTS creative_versions_company_idx
  ON ads.creative_versions (company_id, created_at DESC);

-- ---------------------------------------------------------------------------
-- Branded layout templates for manual creation
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS ads.creative_templates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES ads.companies(id) ON DELETE RESTRICT,
  slug text NOT NULL,
  name text NOT NULL,
  layout_id text NOT NULL,
  aspect_ratio text NOT NULL DEFAULT '1:1',
  production_mode text NOT NULL DEFAULT 'protected_product',
  document jsonb NOT NULL,
  active boolean NOT NULL DEFAULT true,
  created_by uuid NULL,
  updated_by uuid NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT creative_templates_company_slug_uid UNIQUE (company_id, slug),
  CONSTRAINT creative_templates_aspect_chk CHECK (aspect_ratio IN ('1:1', '4:5', '9:16', '16:9'))
);

COMMENT ON TABLE ads.creative_templates IS
  'Company-scoped branded still templates for zero-AI manual advertisement creation.';

-- ---------------------------------------------------------------------------
-- Upgrade existing Phase 4A objects if the original migration was already applied
-- ---------------------------------------------------------------------------
ALTER TABLE ads.creative_documents DROP CONSTRAINT IF EXISTS creative_documents_company_id_fkey;
ALTER TABLE ads.creative_documents
  ADD CONSTRAINT creative_documents_company_id_fkey
  FOREIGN KEY (company_id) REFERENCES ads.companies(id) ON DELETE RESTRICT;

ALTER TABLE ads.creative_documents DROP CONSTRAINT IF EXISTS creative_documents_post_id_fkey;
ALTER TABLE ads.creative_documents
  ADD CONSTRAINT creative_documents_post_id_fkey
  FOREIGN KEY (post_id) REFERENCES ads.posts(id) ON DELETE RESTRICT;

ALTER TABLE ads.creative_documents DROP CONSTRAINT IF EXISTS creative_documents_submission_chk;
ALTER TABLE ads.creative_documents
  ADD CONSTRAINT creative_documents_submission_chk CHECK (
    (status <> 'draft' OR submitted_version_id IS NULL)
    AND (status <> 'submitted' OR submitted_version_id IS NOT NULL)
  );

ALTER TABLE ads.creative_versions DROP CONSTRAINT IF EXISTS creative_versions_document_id_fkey;
ALTER TABLE ads.creative_versions
  ADD CONSTRAINT creative_versions_document_id_fkey
  FOREIGN KEY (document_id) REFERENCES ads.creative_documents(id) ON DELETE RESTRICT;

ALTER TABLE ads.creative_versions DROP CONSTRAINT IF EXISTS creative_versions_company_id_fkey;
ALTER TABLE ads.creative_versions
  ADD CONSTRAINT creative_versions_company_id_fkey
  FOREIGN KEY (company_id) REFERENCES ads.companies(id) ON DELETE RESTRICT;

ALTER TABLE ads.creative_versions DROP CONSTRAINT IF EXISTS creative_versions_post_id_fkey;
ALTER TABLE ads.creative_versions
  ADD CONSTRAINT creative_versions_post_id_fkey
  FOREIGN KEY (post_id) REFERENCES ads.posts(id) ON DELETE RESTRICT;

ALTER TABLE ads.creative_templates DROP CONSTRAINT IF EXISTS creative_templates_company_id_fkey;
ALTER TABLE ads.creative_templates
  ADD CONSTRAINT creative_templates_company_id_fkey
  FOREIGN KEY (company_id) REFERENCES ads.companies(id) ON DELETE RESTRICT;

ALTER TABLE ads.creative_documents DROP CONSTRAINT IF EXISTS creative_documents_submitted_version_id_fkey;
ALTER TABLE ads.creative_documents
  ADD CONSTRAINT creative_documents_submitted_version_id_fkey
  FOREIGN KEY (submitted_version_id) REFERENCES ads.creative_versions(id) ON DELETE RESTRICT;

-- ---------------------------------------------------------------------------
-- Shared Creative Center validation helpers
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION ads.creative_center_require_uuid(p_value text, p_label text)
RETURNS uuid
LANGUAGE plpgsql
IMMUTABLE
AS $$
BEGIN
  IF p_value IS NULL OR btrim(p_value) = '' THEN
    RAISE EXCEPTION '% is required', p_label;
  END IF;
  BEGIN
    RETURN btrim(p_value)::uuid;
  EXCEPTION
    WHEN invalid_text_representation THEN
      RAISE EXCEPTION '% must be a uuid', p_label;
  END;
END;
$$;

CREATE OR REPLACE FUNCTION ads.creative_center_asset_ref_allowed(p_company_id uuid, p_ref text)
RETURNS boolean
LANGUAGE plpgsql
STABLE
AS $$
DECLARE
  ref text;
  company_slug text;
  owned boolean := false;
BEGIN
  IF p_ref IS NULL THEN
    RETURN true;
  END IF;
  ref := btrim(p_ref);
  IF ref = '' THEN
    RETURN true;
  END IF;
  IF lower(ref) LIKE 'javascript:%'
     OR lower(ref) LIKE 'data:%'
     OR lower(ref) LIKE 'file:%'
     OR left(ref, 2) = '//' THEN
    RETURN false;
  END IF;
  IF left(ref, 1) = '/' THEN
    RETURN true;
  END IF;

  SELECT slug INTO company_slug FROM ads.companies WHERE id = p_company_id;
  IF company_slug IS NULL AND NOT EXISTS (SELECT 1 FROM ads.companies WHERE id = p_company_id) THEN
    RETURN false;
  END IF;

  IF ref NOT LIKE 'http://%' AND ref NOT LIKE 'https://%' THEN
    RETURN ref = p_company_id::text
      OR ref LIKE p_company_id::text || '/%'
      OR (company_slug IS NOT NULL AND (ref = company_slug OR ref LIKE company_slug || '/%'));
  END IF;

  SELECT EXISTS (
    SELECT 1
    FROM ads.product_photos
    WHERE company_id = p_company_id
      AND ref IN (photo_url, optimized_url, thumbnail_url)
  ) INTO owned;
  IF owned THEN
    RETURN true;
  END IF;

  IF to_regclass('ads.brand_configs') IS NOT NULL THEN
    SELECT EXISTS (
      SELECT 1 FROM ads.brand_configs
      WHERE company_id = p_company_id AND logo_url = ref
    ) INTO owned;
    IF owned THEN
      RETURN true;
    END IF;
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM ads.posts
    WHERE company_id = p_company_id AND image_url = ref
  ) INTO owned;
  IF owned THEN
    RETURN true;
  END IF;

  RETURN ref LIKE '%/' || p_company_id::text || '/%'
    OR ref LIKE '%/' || p_company_id::text
    OR (
      company_slug IS NOT NULL
      AND (
        ref LIKE '%/' || company_slug || '/%'
        OR ref LIKE '%/' || company_slug
      )
    );
END;
$$;

CREATE OR REPLACE FUNCTION ads.creative_center_assert_product_photo(p_company_id uuid, p_photo_id uuid)
RETURNS void
LANGUAGE plpgsql
STABLE
AS $$
DECLARE
  photo_company uuid;
BEGIN
  IF p_photo_id IS NULL THEN
    RETURN;
  END IF;
  SELECT company_id INTO photo_company FROM ads.product_photos WHERE id = p_photo_id;
  IF photo_company IS NULL OR photo_company <> p_company_id THEN
    RAISE EXCEPTION 'creative document product photograph must belong to the same company';
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION ads.creative_center_assert_document_assets(p_company_id uuid, p_document jsonb)
RETURNS void
LANGUAGE plpgsql
STABLE
AS $$
DECLARE
  photo_id uuid;
  layer jsonb;
  asset_ref text;
  asset_key text;
BEGIN
  IF p_document IS NULL OR jsonb_typeof(p_document) <> 'object' THEN
    RAISE EXCEPTION 'creative document JSON must be an object';
  END IF;

  IF NULLIF(p_document -> 'assets' ->> 'productPhotoId', '') IS NOT NULL THEN
    photo_id := ads.creative_center_require_uuid(
      p_document -> 'assets' ->> 'productPhotoId',
      'creative document productPhotoId'
    );
    PERFORM ads.creative_center_assert_product_photo(p_company_id, photo_id);
  END IF;

  FOREACH asset_key IN ARRAY ARRAY[
    'logoUrl',
    'backgroundPlateUrl',
    'productPhotoUrl',
    'originalArtworkUrl'
  ]
  LOOP
    asset_ref := NULLIF(p_document -> 'assets' ->> asset_key, '');
    IF asset_ref IS NOT NULL
       AND NOT ads.creative_center_asset_ref_allowed(p_company_id, asset_ref) THEN
      RAISE EXCEPTION 'creative document asset % is not owned by this company', asset_key;
    END IF;
  END LOOP;

  IF jsonb_typeof(p_document -> 'layers') = 'array' THEN
    FOR layer IN SELECT value FROM jsonb_array_elements(p_document -> 'layers')
    LOOP
      IF NULLIF(layer -> 'payload' ->> 'productPhotoId', '') IS NOT NULL THEN
        photo_id := ads.creative_center_require_uuid(
          layer -> 'payload' ->> 'productPhotoId',
          'creative document layer productPhotoId'
        );
        PERFORM ads.creative_center_assert_product_photo(p_company_id, photo_id);
      END IF;
      asset_ref := NULLIF(layer -> 'payload' ->> 'assetRef', '');
      IF asset_ref IS NOT NULL
         AND NOT ads.creative_center_asset_ref_allowed(p_company_id, asset_ref) THEN
        RAISE EXCEPTION 'creative document layer assetRef is not owned by this company';
      END IF;
    END LOOP;
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION ads.creative_center_assert_post_ownership(p_company_id uuid, p_post_id uuid)
RETURNS void
LANGUAGE plpgsql
STABLE
AS $$
DECLARE
  post_company uuid;
BEGIN
  IF p_post_id IS NULL THEN
    RETURN;
  END IF;
  SELECT company_id INTO post_company FROM ads.posts WHERE id = p_post_id;
  IF post_company IS NULL OR post_company <> p_company_id THEN
    RAISE EXCEPTION 'creative document post_id must belong to the same company';
  END IF;
END;
$$;

-- ---------------------------------------------------------------------------
-- Document ownership, JSON identity, lifecycle, archival
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION ads.creative_documents_enforce_ownership()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  json_id uuid;
  json_company uuid;
  json_post text;
  json_schema integer;
  json_revision integer;
BEGIN
  PERFORM ads.creative_center_assert_post_ownership(NEW.company_id, NEW.post_id);

  json_id := ads.creative_center_require_uuid(NEW.document ->> 'id', 'creative document id');
  IF json_id <> NEW.id THEN
    RAISE EXCEPTION 'creative document id must match row id';
  END IF;

  json_company := ads.creative_center_require_uuid(NEW.document ->> 'companyId', 'creative document companyId');
  IF json_company <> NEW.company_id THEN
    RAISE EXCEPTION 'creative document companyId must match row company_id';
  END IF;

  BEGIN
    json_schema := (NEW.document ->> 'schemaVersion')::integer;
    json_revision := (NEW.document ->> 'revision')::integer;
  EXCEPTION
    WHEN invalid_text_representation THEN
      RAISE EXCEPTION 'creative document schemaVersion and revision must be integers';
  END;
  IF json_schema IS DISTINCT FROM NEW.schema_version THEN
    RAISE EXCEPTION 'creative document schemaVersion must match row schema_version';
  END IF;
  IF json_revision IS DISTINCT FROM NEW.revision THEN
    RAISE EXCEPTION 'creative document revision must match row revision';
  END IF;
  IF NEW.document ->> 'status' IS DISTINCT FROM NEW.status THEN
    RAISE EXCEPTION 'creative document status must match row status';
  END IF;
  IF NEW.document ->> 'kind' IS DISTINCT FROM NEW.kind THEN
    RAISE EXCEPTION 'creative document kind must match row kind';
  END IF;
  IF NEW.document ->> 'layoutId' IS DISTINCT FROM NEW.layout_id THEN
    RAISE EXCEPTION 'creative document layoutId must match row layout_id';
  END IF;
  IF NEW.document ->> 'aspectRatio' IS DISTINCT FROM NEW.aspect_ratio THEN
    RAISE EXCEPTION 'creative document aspectRatio must match row aspect_ratio';
  END IF;
  IF NEW.document ->> 'productionMode' IS DISTINCT FROM NEW.production_mode THEN
    RAISE EXCEPTION 'creative document productionMode must match row production_mode';
  END IF;
  IF NEW.document ->> 'creativeStyle' IS DISTINCT FROM NEW.creative_style THEN
    RAISE EXCEPTION 'creative document creativeStyle must match row creative_style';
  END IF;

  json_post := NULLIF(NEW.document ->> 'postId', '');
  IF NEW.post_id IS NULL THEN
    IF json_post IS NOT NULL THEN
      RAISE EXCEPTION 'creative document postId must match row post_id';
    END IF;
  ELSE
    IF json_post IS NULL OR ads.creative_center_require_uuid(json_post, 'creative document postId') <> NEW.post_id THEN
      RAISE EXCEPTION 'creative document postId must match row post_id';
    END IF;
  END IF;

  PERFORM ads.creative_center_assert_document_assets(NEW.company_id, NEW.document);
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION ads.creative_documents_is_audit_set_null(
  old_row ads.creative_documents,
  new_row ads.creative_documents
)
RETURNS boolean
LANGUAGE plpgsql
IMMUTABLE
AS $$
BEGIN
  RETURN new_row.id IS NOT DISTINCT FROM old_row.id
    AND new_row.company_id IS NOT DISTINCT FROM old_row.company_id
    AND new_row.post_id IS NOT DISTINCT FROM old_row.post_id
    AND new_row.schema_version IS NOT DISTINCT FROM old_row.schema_version
    AND new_row.kind IS NOT DISTINCT FROM old_row.kind
    AND new_row.status IS NOT DISTINCT FROM old_row.status
    AND new_row.revision IS NOT DISTINCT FROM old_row.revision
    AND new_row.layout_id IS NOT DISTINCT FROM old_row.layout_id
    AND new_row.aspect_ratio IS NOT DISTINCT FROM old_row.aspect_ratio
    AND new_row.production_mode IS NOT DISTINCT FROM old_row.production_mode
    AND new_row.creative_style IS NOT DISTINCT FROM old_row.creative_style
    AND new_row.document IS NOT DISTINCT FROM old_row.document
    AND new_row.submitted_version_id IS NOT DISTINCT FROM old_row.submitted_version_id
    AND new_row.submitted_at IS NOT DISTINCT FROM old_row.submitted_at
    AND new_row.archived_at IS NOT DISTINCT FROM old_row.archived_at
    AND new_row.created_at IS NOT DISTINCT FROM old_row.created_at
    AND (new_row.created_by IS NOT DISTINCT FROM old_row.created_by OR (old_row.created_by IS NOT NULL AND new_row.created_by IS NULL))
    AND (new_row.updated_by IS NOT DISTINCT FROM old_row.updated_by OR (old_row.updated_by IS NOT NULL AND new_row.updated_by IS NULL))
    AND (new_row.submitted_by IS NOT DISTINCT FROM old_row.submitted_by OR (old_row.submitted_by IS NOT NULL AND new_row.submitted_by IS NULL))
    AND (new_row.archived_by IS NOT DISTINCT FROM old_row.archived_by OR (old_row.archived_by IS NOT NULL AND new_row.archived_by IS NULL))
    AND (
      (old_row.created_by IS NOT NULL AND new_row.created_by IS NULL)
      OR (old_row.updated_by IS NOT NULL AND new_row.updated_by IS NULL)
      OR (old_row.submitted_by IS NOT NULL AND new_row.submitted_by IS NULL)
      OR (old_row.archived_by IS NOT NULL AND new_row.archived_by IS NULL)
    );
END;
$$;

CREATE OR REPLACE FUNCTION ads.creative_documents_assert_submitted_version(
  p_document_id uuid,
  p_company_id uuid,
  p_version_id uuid
)
RETURNS void
LANGUAGE plpgsql
STABLE
AS $$
DECLARE
  version_document uuid;
  version_company uuid;
  version_submitted boolean;
BEGIN
  IF p_version_id IS NULL THEN
    RAISE EXCEPTION 'submitted creative documents require submitted_version_id';
  END IF;
  SELECT document_id, company_id, submitted
    INTO version_document, version_company, version_submitted
  FROM ads.creative_versions
  WHERE id = p_version_id;
  IF version_document IS NULL THEN
    RAISE EXCEPTION 'submitted_version_id must reference an existing creative version';
  END IF;
  IF version_document <> p_document_id OR version_company <> p_company_id THEN
    RAISE EXCEPTION 'submitted_version_id must belong to the same document and company';
  END IF;
  IF version_submitted IS NOT TRUE THEN
    RAISE EXCEPTION 'submitted_version_id must reference submitted artwork, not a working draft checkpoint';
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION ads.creative_documents_enforce_lifecycle()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'draft' THEN
      RAISE EXCEPTION 'creative documents must be created as drafts';
    END IF;
    IF NEW.revision <> 1 THEN
      RAISE EXCEPTION 'creative documents must be created at revision 1';
    END IF;
    IF NEW.submitted_version_id IS NOT NULL THEN
      RAISE EXCEPTION 'working drafts cannot reference submitted_version_id';
    END IF;
    NEW.updated_at = now();
    RETURN NEW;
  END IF;

  IF ads.creative_documents_is_audit_set_null(OLD, NEW) THEN
    NEW.updated_at = now();
    RETURN NEW;
  END IF;

  IF OLD.status = 'archived' THEN
    RAISE EXCEPTION 'archived creative documents are immutable';
  END IF;
  IF NEW.id <> OLD.id THEN
    RAISE EXCEPTION 'creative document id cannot change';
  END IF;
  IF NEW.company_id <> OLD.company_id THEN
    RAISE EXCEPTION 'creative document company_id cannot change';
  END IF;
  IF NEW.revision <> OLD.revision + 1 THEN
    RAISE EXCEPTION 'creative document updates must increment revision by 1';
  END IF;

  IF OLD.status = 'submitted' AND NEW.status <> 'archived' THEN
    RAISE EXCEPTION 'submitted creative documents cannot be edited as working drafts';
  END IF;
  IF OLD.status = 'draft' AND NEW.status NOT IN ('draft', 'submitted', 'archived') THEN
    RAISE EXCEPTION 'invalid creative document lifecycle transition';
  END IF;
  IF OLD.status = 'submitted' AND NEW.status NOT IN ('submitted', 'archived') THEN
    RAISE EXCEPTION 'invalid creative document lifecycle transition';
  END IF;

  IF NEW.status = 'draft' AND NEW.submitted_version_id IS NOT NULL THEN
    RAISE EXCEPTION 'working drafts cannot reference submitted_version_id';
  END IF;
  IF NEW.status = 'submitted' THEN
    PERFORM ads.creative_documents_assert_submitted_version(
      NEW.id,
      NEW.company_id,
      NEW.submitted_version_id
    );
  END IF;
  IF NEW.status = 'archived' AND NEW.submitted_version_id IS NOT NULL THEN
    PERFORM ads.creative_documents_assert_submitted_version(
      NEW.id,
      NEW.company_id,
      NEW.submitted_version_id
    );
  END IF;

  NEW.updated_at = now();
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION ads.creative_documents_prevent_delete()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'creative documents cannot be hard deleted; archive the document instead';
END;
$$;

-- ---------------------------------------------------------------------------
-- Version immutability and ownership
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION ads.creative_versions_immutable()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'creative_versions records are immutable';
END;
$$;

CREATE OR REPLACE FUNCTION ads.creative_versions_prevent_delete()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'creative_versions records cannot be deleted';
END;
$$;

CREATE OR REPLACE FUNCTION ads.creative_versions_match_document()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  doc_company uuid;
  doc_post uuid;
  json_id uuid;
  json_company uuid;
  json_schema integer;
  json_revision integer;
  json_post text;
BEGIN
  SELECT company_id, post_id INTO doc_company, doc_post
  FROM ads.creative_documents
  WHERE id = NEW.document_id;
  IF doc_company IS NULL OR doc_company <> NEW.company_id THEN
    RAISE EXCEPTION 'creative_versions.company_id must match the parent document';
  END IF;
  IF NEW.post_id IS DISTINCT FROM doc_post THEN
    RAISE EXCEPTION 'creative_versions.post_id must match the parent document';
  END IF;
  PERFORM ads.creative_center_assert_post_ownership(NEW.company_id, NEW.post_id);

  json_id := ads.creative_center_require_uuid(NEW.document ->> 'id', 'creative version document id');
  IF json_id <> NEW.document_id THEN
    RAISE EXCEPTION 'creative version document id must match document_id';
  END IF;
  json_company := ads.creative_center_require_uuid(NEW.document ->> 'companyId', 'creative version companyId');
  IF json_company <> NEW.company_id THEN
    RAISE EXCEPTION 'creative version companyId must match row company_id';
  END IF;
  BEGIN
    json_schema := (NEW.document ->> 'schemaVersion')::integer;
    json_revision := (NEW.document ->> 'revision')::integer;
  EXCEPTION
    WHEN invalid_text_representation THEN
      RAISE EXCEPTION 'creative version schemaVersion and revision must be integers';
  END;
  IF json_schema IS DISTINCT FROM NEW.schema_version THEN
    RAISE EXCEPTION 'creative version schemaVersion must match row schema_version';
  END IF;
  IF json_revision IS DISTINCT FROM NEW.revision THEN
    RAISE EXCEPTION 'creative version revision must match row revision';
  END IF;

  json_post := NULLIF(NEW.document ->> 'postId', '');
  IF NEW.post_id IS NULL THEN
    IF json_post IS NOT NULL THEN
      RAISE EXCEPTION 'creative version postId must match row post_id';
    END IF;
  ELSE
    IF json_post IS NULL OR ads.creative_center_require_uuid(json_post, 'creative version postId') <> NEW.post_id THEN
      RAISE EXCEPTION 'creative version postId must match row post_id';
    END IF;
  END IF;

  IF NEW.preview_storage_path IS NOT NULL
     AND NOT ads.creative_center_asset_ref_allowed(NEW.company_id, NEW.preview_storage_path) THEN
    RAISE EXCEPTION 'creative version preview_storage_path is not owned by this company';
  END IF;
  IF NEW.final_storage_path IS NOT NULL
     AND NOT ads.creative_center_asset_ref_allowed(NEW.company_id, NEW.final_storage_path) THEN
    RAISE EXCEPTION 'creative version final_storage_path is not owned by this company';
  END IF;

  PERFORM ads.creative_center_assert_document_assets(NEW.company_id, NEW.document);
  RETURN NEW;
END;
$$;

-- ---------------------------------------------------------------------------
-- Template ownership
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION ads.creative_templates_enforce_ownership()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  json_company uuid;
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.company_id <> OLD.company_id THEN
    RAISE EXCEPTION 'creative template company_id cannot change';
  END IF;
  IF NEW.document ->> 'companyId' IS NOT NULL THEN
    json_company := ads.creative_center_require_uuid(NEW.document ->> 'companyId', 'creative template companyId');
    IF json_company <> NEW.company_id THEN
      RAISE EXCEPTION 'creative template companyId must match row company_id';
    END IF;
  ELSE
    RAISE EXCEPTION 'creative template document companyId is required';
  END IF;
  IF NEW.document ->> 'layoutId' IS NOT NULL AND NEW.document ->> 'layoutId' IS DISTINCT FROM NEW.layout_id THEN
    RAISE EXCEPTION 'creative template layoutId must match row layout_id';
  END IF;
  IF NEW.document ->> 'aspectRatio' IS NOT NULL AND NEW.document ->> 'aspectRatio' IS DISTINCT FROM NEW.aspect_ratio THEN
    RAISE EXCEPTION 'creative template aspectRatio must match row aspect_ratio';
  END IF;
  IF NEW.document ->> 'productionMode' IS NOT NULL AND NEW.document ->> 'productionMode' IS DISTINCT FROM NEW.production_mode THEN
    RAISE EXCEPTION 'creative template productionMode must match row production_mode';
  END IF;
  PERFORM ads.creative_center_assert_document_assets(NEW.company_id, NEW.document);
  NEW.updated_at = CASE WHEN TG_OP = 'UPDATE' THEN now() ELSE NEW.updated_at END;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_creative_documents_ownership ON ads.creative_documents;
CREATE TRIGGER trg_creative_documents_ownership
  BEFORE INSERT OR UPDATE
  ON ads.creative_documents
  FOR EACH ROW
  EXECUTE PROCEDURE ads.creative_documents_enforce_ownership();

DROP TRIGGER IF EXISTS trg_creative_documents_lifecycle ON ads.creative_documents;
CREATE TRIGGER trg_creative_documents_lifecycle
  BEFORE INSERT OR UPDATE ON ads.creative_documents
  FOR EACH ROW
  EXECUTE PROCEDURE ads.creative_documents_enforce_lifecycle();

DROP TRIGGER IF EXISTS trg_creative_documents_prevent_delete ON ads.creative_documents;
CREATE TRIGGER trg_creative_documents_prevent_delete
  BEFORE DELETE ON ads.creative_documents
  FOR EACH ROW
  EXECUTE PROCEDURE ads.creative_documents_prevent_delete();

DROP TRIGGER IF EXISTS trg_creative_versions_immutable ON ads.creative_versions;
CREATE TRIGGER trg_creative_versions_immutable
  BEFORE UPDATE ON ads.creative_versions
  FOR EACH ROW
  EXECUTE PROCEDURE ads.creative_versions_immutable();

DROP TRIGGER IF EXISTS trg_creative_versions_prevent_delete ON ads.creative_versions;
CREATE TRIGGER trg_creative_versions_prevent_delete
  BEFORE DELETE ON ads.creative_versions
  FOR EACH ROW
  EXECUTE PROCEDURE ads.creative_versions_prevent_delete();

DROP TRIGGER IF EXISTS trg_creative_versions_match_document ON ads.creative_versions;
CREATE TRIGGER trg_creative_versions_match_document
  BEFORE INSERT ON ads.creative_versions
  FOR EACH ROW
  EXECUTE PROCEDURE ads.creative_versions_match_document();

DROP TRIGGER IF EXISTS trg_creative_templates_ownership ON ads.creative_templates;
CREATE TRIGGER trg_creative_templates_ownership
  BEFORE INSERT OR UPDATE ON ads.creative_templates
  FOR EACH ROW
  EXECUTE PROCEDURE ads.creative_templates_enforce_ownership();

DROP TRIGGER IF EXISTS trg_creative_templates_touch_updated_at ON ads.creative_templates;
CREATE TRIGGER trg_creative_templates_touch_updated_at
  BEFORE UPDATE ON ads.creative_templates
  FOR EACH ROW
  EXECUTE PROCEDURE ads.creative_center_touch_updated_at();

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_namespace WHERE nspname = 'auth') THEN
    ALTER TABLE ads.creative_documents
      ADD CONSTRAINT creative_documents_created_by_fkey
      FOREIGN KEY (created_by) REFERENCES auth.users(id) ON DELETE SET NULL;
  ELSE
    RAISE NOTICE 'auth schema unavailable — skipped creative_documents created_by FK';
  END IF;
EXCEPTION
  WHEN undefined_table THEN
    RAISE NOTICE 'auth.users unavailable — skipped creative_documents created_by FK';
  WHEN invalid_schema_name THEN
    RAISE NOTICE 'auth schema unavailable — skipped creative_documents created_by FK';
  WHEN duplicate_object THEN
    NULL;
END $$;

-- ---------------------------------------------------------------------------
-- RLS: deny browser roles; service_role DML only. No ordinary DELETE on
-- documents or versions. Application APIs still authenticate and authorise.
-- ---------------------------------------------------------------------------
ALTER TABLE ads.creative_documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE ads.creative_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE ads.creative_templates ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE ads.creative_documents FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON TABLE ads.creative_versions FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON TABLE ads.creative_templates FROM PUBLIC, anon, authenticated, service_role;

GRANT SELECT, INSERT, UPDATE ON TABLE ads.creative_documents TO service_role;
GRANT SELECT, INSERT ON TABLE ads.creative_versions TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE ads.creative_templates TO service_role;

DROP POLICY IF EXISTS creative_documents_no_anon ON ads.creative_documents;
CREATE POLICY creative_documents_no_anon
  ON ads.creative_documents FOR ALL TO anon USING (false) WITH CHECK (false);
DROP POLICY IF EXISTS creative_documents_no_authenticated ON ads.creative_documents;
CREATE POLICY creative_documents_no_authenticated
  ON ads.creative_documents FOR ALL TO authenticated USING (false) WITH CHECK (false);

DROP POLICY IF EXISTS creative_versions_no_anon ON ads.creative_versions;
CREATE POLICY creative_versions_no_anon
  ON ads.creative_versions FOR ALL TO anon USING (false) WITH CHECK (false);
DROP POLICY IF EXISTS creative_versions_no_authenticated ON ads.creative_versions;
CREATE POLICY creative_versions_no_authenticated
  ON ads.creative_versions FOR ALL TO authenticated USING (false) WITH CHECK (false);

DROP POLICY IF EXISTS creative_templates_no_anon ON ads.creative_templates;
CREATE POLICY creative_templates_no_anon
  ON ads.creative_templates FOR ALL TO anon USING (false) WITH CHECK (false);
DROP POLICY IF EXISTS creative_templates_no_authenticated ON ads.creative_templates;
CREATE POLICY creative_templates_no_authenticated
  ON ads.creative_templates FOR ALL TO authenticated USING (false) WITH CHECK (false);

COMMIT;
