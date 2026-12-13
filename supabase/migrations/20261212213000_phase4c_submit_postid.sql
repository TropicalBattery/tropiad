-- Phase 4C correction: keep creative_documents.post_id and document.postId aligned.
-- DO NOT auto-apply. Review and execute manually.
-- Additive only. Does not alter ownership triggers, JSON consistency checks,
-- immutable creative_versions rows, or weekly campaign generation.
-- Does not publish advertisements.

BEGIN;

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
  version_post_id uuid;
  version_json_post text;
  submitted_document jsonb;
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

  SELECT revision, post_id, NULLIF(document ->> 'postId', '')
    INTO version_revision, version_post_id, version_json_post
  FROM ads.creative_versions
  WHERE id = p_version_id
    AND document_id = p_document_id
    AND company_id = p_company_id
    AND submitted = true;
  IF version_revision IS NULL OR version_revision <> doc.revision + 1 THEN
    RAISE EXCEPTION 'submitted_version_id must reference submitted artwork for the next draft revision';
  END IF;

  -- The snapshot is taken before an on-demand post exists, so both links may be
  -- null. A linked campaign snapshot must still match the draft advertisement.
  -- The immutable version row is not rewritten after the post link is assigned.
  IF version_post_id IS DISTINCT FROM doc.post_id
     OR version_json_post IS DISTINCT FROM doc.post_id::text THEN
    RAISE EXCEPTION 'submitted artwork post link must match the working draft';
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

  submitted_document := jsonb_set(
    jsonb_set(
      jsonb_set(doc.document, '{status}', '"submitted"'),
      '{revision}',
      to_jsonb(doc.revision + 1)
    ),
    '{postId}',
    to_jsonb(new_post_id::text)
  );

  UPDATE ads.creative_documents
  SET status = 'submitted',
      revision = doc.revision + 1,
      submitted_version_id = p_version_id,
      submitted_at = now(),
      submitted_by = p_submitted_by,
      post_id = new_post_id,
      document = submitted_document,
      updated_by = p_submitted_by
  WHERE id = doc.id;

  RETURN jsonb_build_object('post_id', new_post_id, 'version_id', p_version_id);
END;
$$;

COMMENT ON FUNCTION ads.creative_center_submit_artwork(uuid, uuid, integer, uuid, text, uuid, text, text, text, jsonb) IS
  'Atomically submits Creative Center artwork. On-demand submission assigns the new post id to both creative_documents.post_id and document.postId. Immutable version snapshots are not updated.';

REVOKE ALL ON FUNCTION ads.creative_center_submit_artwork(uuid, uuid, integer, uuid, text, uuid, text, text, text, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION ads.creative_center_submit_artwork(uuid, uuid, integer, uuid, text, uuid, text, text, text, jsonb) TO service_role;

COMMIT;
