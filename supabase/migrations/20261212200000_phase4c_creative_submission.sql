-- Phase 4C: atomic Creative Center submission and tighter asset URL rules.
-- DO NOT auto-apply. Review and execute manually.
-- Does not publish advertisements or authorize weekly campaign generation.

BEGIN;

CREATE OR REPLACE FUNCTION ads.creative_center_asset_ref_allowed(p_company_id uuid, p_ref text)
RETURNS boolean
LANGUAGE plpgsql
STABLE
AS $$
DECLARE
  ref text;
  company_slug text;
  owned boolean := false;
  parsed_host text;
  parsed_path text;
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
  IF ref = '/tbc-logo.png' THEN
    RETURN true;
  END IF;
  IF left(ref, 1) = '/' THEN
    RETURN false;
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

  parsed_host := lower(split_part(split_part(ref, '://', 2), '/', 1));
  IF position('/' IN split_part(ref, '://', 2)) = 0 THEN
    RETURN false;
  END IF;
  parsed_path := substring(split_part(ref, '://', 2) FROM position('/' IN split_part(ref, '://', 2)));
  IF parsed_host <> 'qunnxsxeevoeflqfrzwz.supabase.co' OR parsed_path NOT LIKE '/storage/v1/object/%' THEN
    RETURN false;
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

  RETURN EXISTS (
    SELECT 1
    FROM unnest(string_to_array(trim(both '/' FROM parsed_path), '/')) AS seg
    WHERE seg = p_company_id::text
       OR (company_slug IS NOT NULL AND seg = company_slug)
  );
END;
$$;

CREATE OR REPLACE FUNCTION ads.creative_center_submit_artwork(
  p_company_id uuid,
  p_document_id uuid,
  p_expected_revision integer,
  p_version_id uuid,
  p_image_url text,
  p_submitted_by uuid,
  p_headline text,
  p_supporting text,
  p_cta text,
  p_document jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ads, public
AS $$
DECLARE
  doc ads.creative_documents%ROWTYPE;
  post ads.posts%ROWTYPE;
  new_post_id uuid;
  version_revision integer;
BEGIN
  SELECT * INTO doc
  FROM ads.creative_documents
  WHERE id = p_document_id AND company_id = p_company_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Creative document not found.';
  END IF;
  IF doc.status <> 'draft' THEN
    RAISE EXCEPTION 'Only working drafts can be submitted.';
  END IF;
  IF doc.revision <> p_expected_revision THEN
    RAISE EXCEPTION 'CreativeDocument revision conflict: expected %, current %.', p_expected_revision, doc.revision;
  END IF;

  SELECT revision INTO version_revision
  FROM ads.creative_versions
  WHERE id = p_version_id
    AND document_id = p_document_id
    AND company_id = p_company_id
    AND submitted = true;
  IF version_revision IS NULL OR version_revision <> doc.revision + 1 THEN
    RAISE EXCEPTION 'submitted_version_id must reference submitted artwork for the next draft revision';
  END IF;

  IF doc.post_id IS NULL THEN
    INSERT INTO ads.posts (
      company_id, platform, content_type, content_category, concept, caption,
      image_url, gate1_status, gate2_status, pipeline_stage, run_id,
      scheduled_at, publish_authorized_at, publish_authorized_by,
      publication_authorization_status, featured_product_id, production_mode,
      aspect_ratio
    ) VALUES (
      p_company_id,
      'Instagram',
      'Image',
      'promotional',
      p_headline,
      concat_ws(E'\n', p_headline, p_supporting, p_cta),
      p_image_url,
      'approved',
      'pending',
      'ready',
      NULL,
      NULL,
      NULL,
      NULL,
      'none',
      NULLIF(p_document -> 'assets' ->> 'productPhotoId', '')::uuid,
      doc.production_mode,
      doc.aspect_ratio
    )
    RETURNING id INTO new_post_id;
  ELSE
    SELECT * INTO post FROM ads.posts WHERE id = doc.post_id AND company_id = p_company_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Advertisement was not found for this company.';
    END IF;
    IF post.pipeline_stage = 'published' OR post.published_at IS NOT NULL THEN
      RAISE EXCEPTION 'Published advertisements cannot be modified in place.';
    END IF;
    IF post.zernio_post_id IS NOT NULL THEN
      RAISE EXCEPTION 'Cancel the external scheduled publication before submitting replacement artwork.';
    END IF;

    UPDATE ads.posts
    SET image_url = p_image_url,
        gate2_status = 'pending',
        gate2_reviewed_at = NULL,
        pipeline_stage = 'ready',
        scheduled_at = NULL,
        publish_authorized_at = NULL,
        publish_authorized_by = NULL,
        publication_authorization_status = 'none',
        concept = COALESCE(p_headline, concept),
        updated_at = now()
    WHERE id = post.id;
    new_post_id := post.id;
  END IF;

  UPDATE ads.creative_documents
  SET status = 'submitted',
      revision = doc.revision + 1,
      submitted_version_id = p_version_id,
      submitted_at = now(),
      submitted_by = p_submitted_by,
      post_id = new_post_id,
      document = jsonb_set(
        jsonb_set(doc.document, '{status}', '"submitted"'),
        '{revision}',
        to_jsonb(doc.revision + 1)
      ),
      updated_by = p_submitted_by
  WHERE id = doc.id;

  RETURN jsonb_build_object('post_id', new_post_id, 'version_id', p_version_id);
END;
$$;

REVOKE ALL ON FUNCTION ads.creative_center_submit_artwork(uuid, uuid, integer, uuid, text, uuid, text, text, text, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION ads.creative_center_submit_artwork(uuid, uuid, integer, uuid, text, uuid, text, text, text, jsonb) TO service_role;

COMMIT;
