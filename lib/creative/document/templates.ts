import { randomUUID } from "crypto";

import { createAdminClient } from "@/lib/supabase/admin";
import type { Json, ProductPhoto } from "@/lib/supabase/types";
import {
  assertCreativeDocument,
  type CreativeDocument,
} from "@/lib/creative/document/schema";
import { renderCreativeDocument } from "@/lib/creative/document/render";
import {
  CREATIVE_MEDIA_BUCKET,
} from "@/lib/creative/document/storage";
import {
  getCreativeDocument,
  insertCreativeDocument,
  loadCompanyBrand,
  loadConfirmedProductPhoto,
} from "@/lib/creative/document/store";

export type CreativeTemplateRecord = {
  id: string;
  name: string;
  slug: string;
  layoutId: string;
  aspectRatio: string;
  active: boolean;
  previewUrl: string | null;
  updatedAt: string;
};

const PRICE_OR_PROMO =
  /(?:\$|jmd|usd)\s?\d|\d+\s?%|\b(?:sale|discount|save|off|expires?|limited[- ]time|was\s+\$)\b/i;

function slugify(name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 48);
  return slug || `template-${Date.now()}`;
}

function stripStaleClaims(value: string | null | undefined): string | null {
  if (!value) return null;
  const cleaned = value
    .split(/(?<=[.!?])\s+/)
    .filter((sentence) => !PRICE_OR_PROMO.test(sentence))
    .join(" ")
    .trim();
  return cleaned || null;
}

export function sanitizeTemplateDocument(document: CreativeDocument): CreativeDocument {
  const headline = stripStaleClaims(document.copy.headline) ?? "Tropical Battery";
  return assertCreativeDocument({
    ...document,
    status: "draft",
    postId: null,
    copy: {
      ...document.copy,
      headline,
      supportingText: stripStaleClaims(document.copy.supportingText),
      callToAction: stripStaleClaims(document.copy.callToAction) ?? "Visit a Branch",
      verifiedProductFacts: [],
    },
    assets: {
      ...document.assets,
      originalArtworkUrl: document.assets.originalArtworkUrl ?? null,
    },
    provenance: {
      ...document.provenance,
      source: "template",
      notes: ["Template copy excludes prices, promotional claims, and unverified specifications."],
    },
  });
}

export async function listCreativeTemplateRecords(
  companyId: string,
  includeInactive = false
): Promise<CreativeTemplateRecord[]> {
  const admin = createAdminClient();
  let query = admin
    .from("creative_templates")
    .select("*")
    .eq("company_id", companyId)
    .order("name", { ascending: true });
  if (!includeInactive) query = query.eq("active", true);
  const { data, error } = await query;
  if (error) throw new Error(error.message);
  return (data ?? []).map((row) => {
    const document = row.document as { assets?: { originalArtworkUrl?: string | null } };
    return {
      id: row.id as string,
      name: row.name as string,
      slug: row.slug as string,
      layoutId: row.layout_id as string,
      aspectRatio: row.aspect_ratio as string,
      active: row.active === true,
      previewUrl: document.assets?.originalArtworkUrl ?? null,
      updatedAt: row.updated_at as string,
    };
  });
}

export async function saveCreativeTemplate(params: {
  companyId: string;
  documentId: string;
  name: string;
  createdBy?: string | null;
}): Promise<CreativeTemplateRecord> {
  const record = await getCreativeDocument(params.companyId, params.documentId);
  if (!record) throw new Error("Creative document not found.");
  const name = params.name.trim();
  if (name.length < 2) throw new Error("Template name is required.");
  const rendered = await renderCreativeDocument({
    document: record.document,
    assets: { productEligible: true },
  });
  const admin = createAdminClient();
  const previewPath = `${params.companyId}/creative/templates/${record.id}-${record.revision}.jpg`;
  const upload = await admin.storage.from(CREATIVE_MEDIA_BUCKET).upload(previewPath, rendered.buffer, {
    contentType: "image/jpeg",
    upsert: true,
  });
  if (upload.error) throw new Error(`Template preview upload failed: ${upload.error.message}`);
  const previewUrl = admin.storage.from(CREATIVE_MEDIA_BUCKET).getPublicUrl(previewPath).data.publicUrl;
  const document = sanitizeTemplateDocument({
    ...record.document,
    assets: { ...record.document.assets, originalArtworkUrl: previewUrl },
  });
  const slug = `${slugify(name)}-${record.id.slice(0, 8)}`;
  const { data, error } = await admin
    .from("creative_templates")
    .insert({
      company_id: params.companyId,
      slug,
      name,
      layout_id: document.layoutId,
      aspect_ratio: document.aspectRatio,
      production_mode: document.productionMode,
      document: document as unknown as Json,
      active: true,
      created_by: params.createdBy ?? null,
      updated_by: params.createdBy ?? null,
    })
    .select("*")
    .single();
  if (error || !data) throw new Error(error?.message ?? "Could not save template.");
  return {
    id: data.id as string,
    name: data.name as string,
    slug: data.slug as string,
    layoutId: data.layout_id as string,
    aspectRatio: data.aspect_ratio as string,
    active: true,
    previewUrl,
    updatedAt: data.updated_at as string,
  };
}

export async function setCreativeTemplateActive(params: {
  companyId: string;
  templateId: string;
  active: boolean;
  updatedBy?: string | null;
}): Promise<void> {
  const admin = createAdminClient();
  const { error } = await admin
    .from("creative_templates")
    .update({ active: params.active, updated_by: params.updatedBy ?? null })
    .eq("company_id", params.companyId)
    .eq("id", params.templateId);
  if (error) throw new Error(error.message);
}

function factsFromPhoto(photo: ProductPhoto): string[] {
  return [photo.sku ? `SKU ${photo.sku}` : null, photo.name ? photo.name : null].filter(
    (value): value is string => Boolean(value)
  );
}

export async function createDraftFromTemplate(params: {
  companyId: string;
  templateId: string;
  productPhotoId: string;
  headline?: string | null;
  supportingText?: string | null;
  callToAction?: string | null;
  createdBy?: string | null;
}): Promise<import("@/lib/creative/document/store").CreativeDocumentRecord> {
  const admin = createAdminClient();
  const { data, error } = await admin
    .from("creative_templates")
    .select("*")
    .eq("company_id", params.companyId)
    .eq("id", params.templateId)
    .eq("active", true)
    .maybeSingle();
  if (error || !data) throw new Error("Template was not found for this company.");
  const template = sanitizeTemplateDocument(assertCreativeDocument(data.document));
  const photo = await loadConfirmedProductPhoto(params.companyId, params.productPhotoId);
  const brand = await loadCompanyBrand(params.companyId);
  if (brand.company_id !== params.companyId) {
    throw new Error("Brand configuration does not belong to this company.");
  }
  const photoUrl = photo.optimized_url || photo.photo_url;
  const documentId = randomUUID();
  const now = new Date().toISOString();
  const headline = stripStaleClaims(params.headline) ?? template.copy.headline;
  const document = assertCreativeDocument({
    ...template,
    id: documentId,
    companyId: params.companyId,
    postId: null,
    status: "draft",
    revision: 1,
    copy: {
      headline,
      supportingText: stripStaleClaims(params.supportingText) ?? template.copy.supportingText,
      callToAction: stripStaleClaims(params.callToAction) ?? template.copy.callToAction,
      verifiedProductFacts: factsFromPhoto(photo),
    },
    assets: {
      ...template.assets,
      productPhotoId: photo.id,
      productPhotoUrl: photoUrl,
      originalArtworkUrl: null,
    },
    layers: template.layers.map((layer) => {
      if (layer.type !== "product") return layer;
      return {
        ...layer,
        payload: {
          ...layer.payload,
          productPhotoId: photo.id,
          assetRef: photoUrl,
          sku: photo.sku,
          name: photo.name,
          mimeType: photo.mime_type,
          hasTransparency: photo.has_transparency,
        },
      };
    }),
    provenance: {
      source: "template",
      importedFromPostId: null,
      fidelity: null,
      notes: [`Created from template ${data.name}.`],
      createdBy: params.createdBy ?? null,
      createdAt: now,
      updatedAt: now,
    },
  });
  const created = await insertCreativeDocument({
    companyId: params.companyId,
    document,
    createdBy: params.createdBy ?? null,
  });
  return created;
}
