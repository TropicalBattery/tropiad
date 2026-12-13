import { createAdminClient } from "@/lib/supabase/admin";
import type { Json } from "@/lib/supabase/types";
import { renderCreativeDocument } from "@/lib/creative/document/render";
import {
  assertCreativeDocument,
  type CreativeDocument,
} from "@/lib/creative/document/schema";
import {
  CREATIVE_MEDIA_BUCKET,
  creativeDraftStoragePath,
} from "@/lib/creative/document/storage";
import {
  CreativeDocumentConflictError,
  getCreativeDocument,
  saveCreativeDocumentDraft,
  type CreativeDocumentRecord,
} from "@/lib/creative/document/store";

export type CreativeVersionRecord = {
  id: string;
  documentId: string;
  revision: number;
  submitted: boolean;
  previewUrl: string | null;
  finalUrl: string | null;
  createdAt: string;
  createdBy: string | null;
  authorName: string;
  headline: string;
  document: CreativeDocument;
};

function publicUrl(path: string | null): string | null {
  if (!path) return null;
  if (path.startsWith("http://") || path.startsWith("https://") || path.startsWith("/")) {
    return path;
  }
  const admin = createAdminClient();
  return admin.storage.from(CREATIVE_MEDIA_BUCKET).getPublicUrl(path).data.publicUrl;
}

async function authorName(userId: string | null): Promise<string> {
  if (!userId) return "Unknown operator";
  const admin = createAdminClient();
  const { data, error } = await admin.auth.admin.getUserById(userId);
  if (error || !data.user) return "Operator";
  const fullName =
    typeof data.user.user_metadata?.full_name === "string"
      ? data.user.user_metadata.full_name.trim()
      : "";
  return fullName || data.user.email || "Operator";
}

export async function checkpointCreativeVersion(params: {
  companyId: string;
  record: CreativeDocumentRecord;
  createdBy?: string | null;
  submitted?: boolean;
  finalStoragePath?: string | null;
  revision?: number;
  document?: CreativeDocumentRecord["document"];
}): Promise<string> {
  const admin = createAdminClient();
  const revision = params.revision ?? params.record.revision;
  const document = params.document ?? params.record.document;
  const rendered = await renderCreativeDocument({
    document,
    assets: { productEligible: true },
  });
  const previewPath = creativeDraftStoragePath({
    companyId: params.companyId,
    documentId: params.record.id,
    revision,
    kind: "preview",
  });
  const { error: uploadError } = await admin.storage
    .from(CREATIVE_MEDIA_BUCKET)
    .upload(previewPath, rendered.buffer, {
      contentType: "image/jpeg",
      upsert: true,
    });
  if (uploadError) {
    throw new Error(`Version preview upload failed: ${uploadError.message}`);
  }

  const existing = await admin
    .from("creative_versions")
    .select("id")
    .eq("document_id", params.record.id)
    .eq("revision", revision)
    .maybeSingle();
  if (existing.data?.id) return existing.data.id as string;

  const { data, error } = await admin
    .from("creative_versions")
    .insert({
      document_id: params.record.id,
      company_id: params.companyId,
      post_id: params.record.postId,
      revision,
      schema_version: 1,
      document: document as unknown as Json,
      preview_storage_path: previewPath,
      final_storage_path: params.finalStoragePath ?? null,
      validation: params.record.document.validation as unknown as Json,
      submitted: params.submitted === true,
      created_by: params.createdBy ?? null,
    })
    .select("id")
    .single();
  if (error || !data) {
    throw new Error(error?.message ?? "Could not save artwork version.");
  }
  return data.id as string;
}

export async function listCreativeVersions(
  companyId: string,
  documentId: string
): Promise<CreativeVersionRecord[]> {
  const admin = createAdminClient();
  const { data, error } = await admin
    .from("creative_versions")
    .select("*")
    .eq("company_id", companyId)
    .eq("document_id", documentId)
    .order("revision", { ascending: false });
  if (error) throw new Error(error.message);
  const rows = data ?? [];
  const authors = new Map<string, string>();
  const versions: CreativeVersionRecord[] = [];
  for (const row of rows) {
    const createdBy = (row.created_by as string | null) ?? null;
    if (createdBy && !authors.has(createdBy)) {
      authors.set(createdBy, await authorName(createdBy));
    }
    const document = assertCreativeDocument(row.document);
    versions.push({
      id: row.id as string,
      documentId: row.document_id as string,
      revision: row.revision as number,
      submitted: row.submitted === true,
      previewUrl: publicUrl((row.preview_storage_path as string | null) ?? null),
      finalUrl: publicUrl((row.final_storage_path as string | null) ?? null),
      createdAt: row.created_at as string,
      createdBy,
      authorName: createdBy ? authors.get(createdBy) ?? "Operator" : "Unknown operator",
      headline: document.copy.headline,
      document,
    });
  }
  return versions;
}

export async function restoreCreativeVersion(params: {
  companyId: string;
  documentId: string;
  versionId: string;
  expectedRevision: number;
  restoredBy?: string | null;
}): Promise<CreativeDocumentRecord> {
  const current = await getCreativeDocument(params.companyId, params.documentId);
  if (!current) throw new Error("Creative document not found.");
  if (current.status !== "draft") {
    throw new Error("Only working drafts can restore an earlier artwork version.");
  }
  if (current.revision !== params.expectedRevision) {
    throw new CreativeDocumentConflictError(params.expectedRevision, current.revision);
  }
  const admin = createAdminClient();
  const { data, error } = await admin
    .from("creative_versions")
    .select("*")
    .eq("company_id", params.companyId)
    .eq("document_id", params.documentId)
    .eq("id", params.versionId)
    .maybeSingle();
  if (error || !data) throw new Error("Artwork version not found.");
  const snapshot = assertCreativeDocument(data.document);
  const restored = assertCreativeDocument({
    ...snapshot,
    id: current.id,
    companyId: params.companyId,
    postId: current.postId,
    status: "draft",
    revision: current.revision,
  });
  const saved = await saveCreativeDocumentDraft({
    companyId: params.companyId,
    id: current.id,
    expectedRevision: params.expectedRevision,
    document: restored,
    updatedBy: params.restoredBy ?? null,
  });
  await checkpointCreativeVersion({
    companyId: params.companyId,
    record: saved,
    createdBy: params.restoredBy ?? null,
    submitted: false,
  });
  return saved;
}
