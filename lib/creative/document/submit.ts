import { createAdminClient } from "@/lib/supabase/admin";
import type { Json } from "@/lib/supabase/types";
import { renderCreativeDocument } from "@/lib/creative/document/render";
import {
  CREATIVE_MEDIA_BUCKET,
  canPromoteCreativeVersionToPost,
  creativeDraftStoragePath,
} from "@/lib/creative/document/storage";
import {
  CreativeDocumentConflictError,
  getCreativeDocument,
  loadCompanyPost,
} from "@/lib/creative/document/store";
import { checkpointCreativeVersion } from "@/lib/creative/document/versions";

function isPublishedPost(post: {
  pipeline_stage: string;
  published_at: string | null;
  zernio_post_id: string | null;
}): boolean {
  return post.pipeline_stage === "published" || Boolean(post.published_at);
}

export async function submitCreativeDocument(params: {
  companyId: string;
  documentId: string;
  expectedRevision: number;
  submittedBy: string;
}): Promise<{ documentId: string; postId: string; versionId: string }> {
  const record = await getCreativeDocument(params.companyId, params.documentId);
  if (!record) throw new Error("Creative document not found.");
  if (record.status !== "draft") {
    throw new Error("Only working drafts can be submitted.");
  }
  if (record.revision !== params.expectedRevision) {
    throw new CreativeDocumentConflictError(params.expectedRevision, record.revision);
  }

  const rendered = await renderCreativeDocument({
    document: record.document,
    assets: { productEligible: true },
  });
  const blocking = rendered.warnings.filter((issue) => issue.severity === "error");
  if (
    blocking.length > 0 ||
    !canPromoteCreativeVersionToPost({
      rendered: true,
      validated: blocking.length === 0,
      explicitlySubmitted: true,
    })
  ) {
    throw new Error(
      `Artwork failed validation: ${blocking.map((issue) => issue.message).join("; ") || "validation failed"}`
    );
  }

  const admin = createAdminClient();
  const finalPath = creativeDraftStoragePath({
    companyId: params.companyId,
    documentId: record.id,
    revision: record.revision,
    kind: "final",
  });
  const upload = await admin.storage.from(CREATIVE_MEDIA_BUCKET).upload(finalPath, rendered.buffer, {
    contentType: "image/jpeg",
    upsert: true,
  });
  if (upload.error) throw new Error(`Artwork upload failed: ${upload.error.message}`);
  const imageUrl = admin.storage.from(CREATIVE_MEDIA_BUCKET).getPublicUrl(finalPath).data.publicUrl;

  let originalArtworkUrl = record.document.assets.originalArtworkUrl ?? null;
  if (record.postId) {
    const post = await loadCompanyPost(params.companyId, record.postId);
    if (isPublishedPost(post)) {
      throw new Error("Published advertisements cannot be modified in place. Duplicate the artwork into a new draft.");
    }
    if (post.zernio_post_id && !post.published_at) {
      throw new Error(
        "This advertisement has an external scheduled publication. Cancel that schedule before submitting replacement artwork."
      );
    }
    originalArtworkUrl = post.image_url ?? originalArtworkUrl;
  }

  const submittedRevision = record.revision + 1;
  const submittedDocument = {
    ...record.document,
    revision: submittedRevision,
    status: "submitted" as const,
    assets: {
      ...record.document.assets,
      originalArtworkUrl,
    },
  };
  const versionId = await checkpointCreativeVersion({
    companyId: params.companyId,
    record,
    createdBy: params.submittedBy,
    submitted: true,
    finalStoragePath: finalPath,
    revision: submittedRevision,
    document: submittedDocument,
  });

  await checkpointCreativeVersion({
    companyId: params.companyId,
    record,
    createdBy: params.submittedBy,
    submitted: false,
  });

  const { data, error } = await admin.rpc(
    "creative_center_submit_artwork" as never,
    {
      p_company_id: params.companyId,
      p_document_id: record.id,
      p_expected_revision: params.expectedRevision,
      p_version_id: versionId,
      p_image_url: imageUrl,
      p_submitted_by: params.submittedBy,
      p_headline: record.document.copy.headline,
      p_supporting: record.document.copy.supportingText ?? null,
      p_cta: record.document.copy.callToAction ?? null,
      p_document: record.document as unknown as Json,
    } as never
  );
  if (error) {
    if (/creative_center_submit_artwork|schema cache|could not find/i.test(error.message)) {
      throw new Error(
        "Creative Center submission function is not installed. Apply supabase/migrations/20261212200000_phase4c_creative_submission.sql manually."
      );
    }
    throw new Error(error.message);
  }
  const result = data as { post_id?: string } | null;
  if (!result?.post_id) throw new Error("Submission did not return an advertisement.");
  return { documentId: record.id, postId: result.post_id, versionId };
}
