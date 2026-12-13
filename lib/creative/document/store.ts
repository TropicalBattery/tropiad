import { createAdminClient } from "@/lib/supabase/admin";
import type { BrandConfig, Json, Post, ProductPhoto } from "@/lib/supabase/types";
import {
  assertCreativeDocument,
  type CreativeDocument,
} from "@/lib/creative/document/schema";
import { validateCreativeDocument } from "@/lib/creative/document/validate";
import { creativeAssetRefAllowed } from "@/lib/creative/document/asset-url";

export class CreativeStoreUnavailableError extends Error {
  readonly code = "migration_required";
  constructor() {
    super(
      "Creative Center tables are not available. Apply supabase/migrations/20261212120000_phase4a_creative_documents.sql manually before using document persistence."
    );
    this.name = "CreativeStoreUnavailableError";
  }
}

export class CreativeDocumentConflictError extends Error {
  readonly code = "revision_conflict";
  constructor(expected: number, actual: number, message?: string) {
    super(
      message ??
        `CreativeDocument revision conflict: expected ${expected}, current ${actual}. Reload before saving.`
    );
    this.name = "CreativeDocumentConflictError";
  }
}

export type CreativeDocumentRecord = {
  id: string;
  companyId: string;
  postId: string | null;
  status: "draft" | "submitted" | "archived";
  revision: number;
  document: CreativeDocument;
  updatedAt: string;
  createdAt: string;
};

function isMissingRelation(error: { message?: string; code?: string } | null): boolean {
  if (!error) return false;
  const message = `${error.code ?? ""} ${error.message ?? ""}`.toLowerCase();
  return (
    error.code === "42P01" ||
    error.code === "PGRST205" ||
    message.includes("schema cache") ||
    /relation ["']?(ads\.)?creative_(documents|versions|templates)["']? does not exist/.test(message)
  );
}

function isRevisionConflictMessage(error: { message?: string } | null): boolean {
  const message = error?.message ?? "";
  return /increment revision by 1|revision conflict/i.test(message);
}

function throwIfStoreError(error: { message?: string; code?: string } | null): void {
  if (!error) return;
  if (isMissingRelation(error)) {
    throw new CreativeStoreUnavailableError();
  }
  if (isRevisionConflictMessage(error)) {
    throw new CreativeDocumentConflictError(
      0,
      0,
      "CreativeDocument revision conflict. Reload before saving."
    );
  }
  throw new Error(error.message ?? "Creative Center persistence failed.");
}

function toRecord(row: {
  id: string;
  company_id: string;
  post_id: string | null;
  status: string;
  revision: number;
  document: Json;
  updated_at: string;
  created_at: string;
}): CreativeDocumentRecord {
  return {
    id: row.id,
    companyId: row.company_id,
    postId: row.post_id,
    status: row.status as CreativeDocumentRecord["status"],
    revision: row.revision,
    document: assertCreativeDocument(row.document),
    updatedAt: row.updated_at,
    createdAt: row.created_at,
  };
}

export async function listCreativeDocuments(companyId: string): Promise<CreativeDocumentRecord[]> {
  const admin = createAdminClient();
  const { data, error } = await admin
    .from("creative_documents")
    .select("*")
    .eq("company_id", companyId)
    .neq("status", "archived")
    .order("updated_at", { ascending: false });
  throwIfStoreError(error);
  return (data ?? []).map((row) => toRecord(row));
}

export async function getCreativeDocument(
  companyId: string,
  id: string
): Promise<CreativeDocumentRecord | null> {
  const admin = createAdminClient();
  const { data, error } = await admin
    .from("creative_documents")
    .select("*")
    .eq("company_id", companyId)
    .eq("id", id)
    .maybeSingle();
  throwIfStoreError(error);
  return data ? toRecord(data) : null;
}

export async function findDraftForPost(
  companyId: string,
  postId: string
): Promise<CreativeDocumentRecord | null> {
  const admin = createAdminClient();
  const { data, error } = await admin
    .from("creative_documents")
    .select("*")
    .eq("company_id", companyId)
    .eq("post_id", postId)
    .eq("status", "draft")
    .order("updated_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  throwIfStoreError(error);
  return data ? toRecord(data) : null;
}

export async function insertCreativeDocument(params: {
  companyId: string;
  document: CreativeDocument;
  createdBy?: string | null;
}): Promise<CreativeDocumentRecord> {
  const document = assertCreativeDocument(params.document);
  if (document.companyId !== params.companyId) {
    throw new Error("Creative document companyId must match the authorised company.");
  }
  await assertDocumentAssetsOwned(params.companyId, document);
  const admin = createAdminClient();
  const { data, error } = await admin
    .from("creative_documents")
    .insert({
      id: document.id,
      company_id: params.companyId,
      post_id: document.postId,
      schema_version: document.schemaVersion,
      kind: document.kind,
      status: document.status,
      revision: document.revision,
      layout_id: document.layoutId,
      aspect_ratio: document.aspectRatio,
      production_mode: document.productionMode,
      creative_style: document.creativeStyle ?? null,
      document: document as unknown as Json,
      created_by: params.createdBy ?? null,
      updated_by: params.createdBy ?? null,
    })
    .select("*")
    .single();
  throwIfStoreError(error);
  if (!data) throw new Error("Failed to create creative document.");
  return toRecord(data);
}

export async function saveCreativeDocumentDraft(params: {
  companyId: string;
  id: string;
  expectedRevision: number;
  document: CreativeDocument;
  updatedBy?: string | null;
}): Promise<CreativeDocumentRecord> {
  const current = await getCreativeDocument(params.companyId, params.id);
  if (!current) {
    throw new Error("Creative document not found.");
  }
  if (current.status === "archived") {
    throw new Error("Archived creative documents cannot be edited.");
  }
  if (current.status === "submitted") {
    throw new Error("Submitted creative documents cannot be edited as working drafts.");
  }
  if (current.revision !== params.expectedRevision) {
    throw new CreativeDocumentConflictError(params.expectedRevision, current.revision);
  }

  const incoming = assertCreativeDocument({
    ...params.document,
    id: current.id,
    companyId: params.companyId,
    revision: current.revision + 1,
    status: "draft",
  });
  await assertDocumentAssetsOwned(params.companyId, incoming);
  const { issues } = validateCreativeDocument(incoming);
  const next: CreativeDocument = {
    ...incoming,
    validation: {
      ...incoming.validation,
      issues,
      passed: issues.every((issue) => issue.severity !== "error"),
    },
  };

  const admin = createAdminClient();
  const { data, error } = await admin
    .from("creative_documents")
    .update({
      revision: next.revision,
      status: "draft",
      layout_id: next.layoutId,
      aspect_ratio: next.aspectRatio,
      production_mode: next.productionMode,
      creative_style: next.creativeStyle ?? null,
      document: next as unknown as Json,
      updated_by: params.updatedBy ?? null,
      post_id: next.postId,
    })
    .eq("id", params.id)
    .eq("company_id", params.companyId)
    .eq("revision", params.expectedRevision)
    .select("*")
    .maybeSingle();
  throwIfStoreError(error);
  if (!data) {
    const latest = await getCreativeDocument(params.companyId, params.id);
    throw new CreativeDocumentConflictError(
      params.expectedRevision,
      latest?.revision ?? current.revision
    );
  }
  return toRecord(data);
}

export async function archiveCreativeDocument(params: {
  companyId: string;
  id: string;
  expectedRevision?: number;
  archivedBy?: string | null;
}): Promise<CreativeDocumentRecord> {
  const current = await getCreativeDocument(params.companyId, params.id);
  if (!current) throw new Error("Creative document not found.");
  if (current.status === "archived") {
    throw new Error("Archived creative documents cannot be edited.");
  }
  const expectedRevision = params.expectedRevision ?? current.revision;
  if (current.revision !== expectedRevision) {
    throw new CreativeDocumentConflictError(expectedRevision, current.revision);
  }
  const admin = createAdminClient();
  const { data, error } = await admin
    .from("creative_documents")
    .update({
      status: "archived",
      archived_at: new Date().toISOString(),
      archived_by: params.archivedBy ?? null,
      revision: expectedRevision + 1,
      document: {
        ...current.document,
        status: "archived",
        revision: expectedRevision + 1,
      } as unknown as Json,
    })
    .eq("id", params.id)
    .eq("company_id", params.companyId)
    .eq("revision", expectedRevision)
    .select("*")
    .maybeSingle();
  throwIfStoreError(error);
  if (!data) {
    const latest = await getCreativeDocument(params.companyId, params.id);
    throw new CreativeDocumentConflictError(expectedRevision, latest?.revision ?? current.revision);
  }
  return toRecord(data);
}

export async function listCreativeTemplates(companyId: string) {
  const admin = createAdminClient();
  const { data, error } = await admin
    .from("creative_templates")
    .select("*")
    .eq("company_id", companyId)
    .eq("active", true)
    .order("name", { ascending: true });
  if (error && isMissingRelation(error)) {
    return [];
  }
  throwIfStoreError(error);
  return data ?? [];
}

export async function loadCompanyBrand(companyId: string): Promise<BrandConfig> {
  const admin = createAdminClient();
  const { data, error } = await admin
    .from("brand_configs")
    .select("*")
    .eq("company_id", companyId)
    .maybeSingle();
  if (error || !data) {
    throw new Error(error?.message ?? "Brand configuration is missing.");
  }
  return data as BrandConfig;
}

export async function loadConfirmedProductPhoto(
  companyId: string,
  photoId: string
): Promise<ProductPhoto> {
  const admin = createAdminClient();
  const { data, error } = await admin
    .from("product_photos")
    .select("*")
    .eq("id", photoId)
    .eq("company_id", companyId)
    .maybeSingle();
  if (error || !data) {
    throw new Error("Product photograph was not found for this company.");
  }
  const photo = data as ProductPhoto;
  if (!photo.active || photo.match_status !== "confirmed") {
    throw new Error("Manual product advertisements require a confirmed active product photograph.");
  }
  return photo;
}

export async function loadCompanyPost(companyId: string, postId: string): Promise<Post> {
  const admin = createAdminClient();
  const { data, error } = await admin
    .from("posts")
    .select("*")
    .eq("id", postId)
    .eq("company_id", companyId)
    .maybeSingle();
  if (error || !data) {
    throw new Error("Advertisement was not found for this company.");
  }
  return data as Post;
}

function isOwnedStorageUrl(
  companyId: string,
  companySlug: string | null,
  url: string,
  ownedUrls: Set<string>
): boolean {
  return creativeAssetRefAllowed({ companyId, companySlug, ref: url, ownedUrls });
}

async function loadCompanyAssetScope(companyId: string): Promise<{
  slug: string | null;
  ownedUrls: Set<string>;
}> {
  const admin = createAdminClient();
  const [{ data: company }, { data: brand }, { data: photos }, { data: posts }] = await Promise.all([
    admin.from("companies").select("slug").eq("id", companyId).maybeSingle(),
    admin.from("brand_configs").select("logo_url").eq("company_id", companyId).maybeSingle(),
    admin
      .from("product_photos")
      .select("photo_url, optimized_url, thumbnail_url")
      .eq("company_id", companyId),
    admin.from("posts").select("image_url").eq("company_id", companyId),
  ]);
  const ownedUrls = new Set<string>();
  if (brand?.logo_url) ownedUrls.add(brand.logo_url);
  for (const photo of photos ?? []) {
    for (const url of [photo.photo_url, photo.optimized_url, photo.thumbnail_url]) {
      if (url) ownedUrls.add(url);
    }
  }
  for (const post of posts ?? []) {
    if (post.image_url) ownedUrls.add(post.image_url);
  }
  return { slug: company?.slug ?? null, ownedUrls };
}

function collectDocumentAssetRefs(document: CreativeDocument): string[] {
  const refs = [
    document.assets.logoUrl,
    document.assets.backgroundPlateUrl,
    document.assets.productPhotoUrl,
    document.assets.originalArtworkUrl,
  ];
  for (const layer of document.layers) {
    if ("assetRef" in layer.payload && layer.payload.assetRef) {
      refs.push(layer.payload.assetRef);
    }
  }
  return refs.filter((value): value is string => Boolean(value));
}

async function assertDocumentAssetsOwned(
  companyId: string,
  document: CreativeDocument
): Promise<void> {
  const photoId = document.assets.productPhotoId;
  if (photoId) {
    const photo = await loadConfirmedProductPhoto(companyId, photoId);
    const ownedUrls = [photo.photo_url, photo.optimized_url, photo.thumbnail_url].filter(
      (value): value is string => Boolean(value)
    );
    const product = document.layers.find((layer) => layer.type === "product");
    if (
      product &&
      product.type === "product" &&
      ownedUrls.length > 0 &&
      !ownedUrls.includes(product.payload.assetRef)
    ) {
      throw new Error("Product photograph URL does not belong to the confirmed company asset.");
    }
    if (document.assets.productPhotoUrl && ownedUrls.length > 0 && !ownedUrls.includes(document.assets.productPhotoUrl)) {
      throw new Error("Product photograph URL does not belong to the confirmed company asset.");
    }
  }

  for (const layer of document.layers) {
    if (layer.type === "product") {
      await loadConfirmedProductPhoto(companyId, layer.payload.productPhotoId);
    }
  }

  const scope = await loadCompanyAssetScope(companyId);
  for (const ref of collectDocumentAssetRefs(document)) {
    if (!isOwnedStorageUrl(companyId, scope.slug, ref, scope.ownedUrls)) {
      throw new Error("Creative document asset references must belong to this company.");
    }
  }
}

export function isCreativeStoreUnavailable(error: unknown): boolean {
  return error instanceof CreativeStoreUnavailableError;
}

export function isCreativeRevisionConflict(error: unknown): boolean {
  return error instanceof CreativeDocumentConflictError;
}
