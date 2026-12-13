import { randomUUID } from "crypto";

import { requireAppSession } from "@/lib/api/require-post-access";
import { apiError, apiSuccess } from "@/lib/api/response";
import { creativeApiError } from "@/lib/creative/document/api";
import { importCreativeDocumentFromPost } from "@/lib/creative/document/import-post";
import { createManualAdvertisementDocument } from "@/lib/creative/document/manual";
import { createDraftFromTemplate } from "@/lib/creative/document/templates";
import {
  findDraftForPost,
  insertCreativeDocument,
  listCreativeDocuments,
  listCreativeTemplates,
  loadCompanyBrand,
  loadCompanyPost,
  loadConfirmedProductPhoto,
} from "@/lib/creative/document/store";
import { ASPECT_RATIOS, LAYOUT_IDS, type AspectRatio, type LayoutId } from "@/lib/creative/types";
import { createAdminClient } from "@/lib/supabase/admin";
import type { ProductPhoto } from "@/lib/supabase/types";

export const dynamic = "force-dynamic";

const inflightPostDrafts = new Map<
  string,
  Promise<{ document: Awaited<ReturnType<typeof insertCreativeDocument>>; reused: boolean }>
>();

export async function GET() {
  const access = await requireAppSession("workspace.view");
  if (!access.ok) return access.response;
  try {
    const [documents, templates] = await Promise.all([
      listCreativeDocuments(access.companyId),
      listCreativeTemplates(access.companyId),
    ]);
    return apiSuccess({ documents, templates });
  } catch (error) {
    return creativeApiError(error);
  }
}

export async function POST(request: Request) {
  const access = await requireAppSession("creative.edit");
  if (!access.ok) return access.response;

  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return apiError("Invalid JSON body.", 400);
  }

  try {
    const brand = await loadCompanyBrand(access.companyId);
    const admin = createAdminClient();
    const { data: company } = await admin
      .from("companies")
      .select("name")
      .eq("id", access.companyId)
      .maybeSingle();
    const companyName = company?.name ?? "Tropical Battery";

    if (typeof body.postId === "string" && body.postId.trim()) {
      const postId = body.postId.trim();
      const lockKey = `${access.companyId}:${postId}`;
      const pending = inflightPostDrafts.get(lockKey);
      if (pending) {
        const opened = await pending;
        return apiSuccess({ document: opened.document, reused: true, mutatedPost: false });
      }

      const work = (async () => {
        const existing = await findDraftForPost(access.companyId, postId);
        if (existing) {
          return { document: existing, reused: true };
        }
        const post = await loadCompanyPost(access.companyId, postId);
        if (post.content_type.trim().toLowerCase() !== "image") {
          throw new Error("Creative Center cannot open this advertisement because it is not a static image.");
        }
        const published =
          post.pipeline_stage === "published" || Boolean(post.published_at) || Boolean(post.zernio_post_id);
        let productPhoto: ProductPhoto | null = null;
        if (post.featured_product_id) {
          const { data } = await admin
            .from("product_photos")
            .select("*")
            .eq("id", post.featured_product_id)
            .eq("company_id", access.companyId)
            .maybeSingle();
          productPhoto = (data as ProductPhoto | null) ?? null;
        }
        const imported = await importCreativeDocumentFromPost({
          post,
          brandConfig: brand,
          companyName,
          productPhoto,
          documentId: randomUUID(),
        });
        const document = published
          ? {
              ...imported.document,
              postId: null,
              provenance: {
                ...imported.document.provenance,
                notes: [
                  ...imported.document.provenance.notes,
                  "Duplicated from a published advertisement. The published post was not modified.",
                ],
              },
            }
          : imported.document;
        const created = await insertCreativeDocument({
          companyId: access.companyId,
          document,
          createdBy: access.sessionUser.id,
        });
        return { document: created, reused: false };
      })();
      inflightPostDrafts.set(lockKey, work);
      try {
        const opened = await work;
        return apiSuccess({
          document: opened.document,
          reused: opened.reused,
          mutatedPost: false,
        });
      } finally {
        inflightPostDrafts.delete(lockKey);
      }
    }

    if (typeof body.templateId === "string" && body.templateId.trim()) {
      if (typeof body.productPhotoId !== "string" || !body.productPhotoId) {
        return apiError("A confirmed product photograph is required to create from a template.", 400);
      }
      const created = await createDraftFromTemplate({
        companyId: access.companyId,
        templateId: body.templateId.trim(),
        productPhotoId: body.productPhotoId,
        headline: typeof body.headline === "string" ? body.headline : null,
        supportingText: typeof body.supportingText === "string" ? body.supportingText : null,
        callToAction: typeof body.callToAction === "string" ? body.callToAction : null,
        createdBy: access.sessionUser.id,
      });
      return apiSuccess({ document: created, reused: false }, 201);
    }

    const layoutId = LAYOUT_IDS.includes(body.layoutId as LayoutId)
      ? (body.layoutId as LayoutId)
      : "product_spotlight";
    const aspectRatio = ASPECT_RATIOS.includes(body.aspectRatio as AspectRatio)
      ? (body.aspectRatio as AspectRatio)
      : "1:1";
    const photo =
      typeof body.productPhotoId === "string" && body.productPhotoId
        ? await loadConfirmedProductPhoto(access.companyId, body.productPhotoId)
        : null;
    const facts = Array.isArray(body.verifiedProductFacts)
      ? body.verifiedProductFacts.filter((item): item is string => typeof item === "string")
      : [];

    const document = createManualAdvertisementDocument({
      documentId: randomUUID(),
      companyId: access.companyId,
      brandConfig: brand,
      companyName,
      photo,
      headline: typeof body.headline === "string" ? body.headline : "",
      supportingText: typeof body.supportingText === "string" ? body.supportingText : null,
      callToAction: typeof body.callToAction === "string" ? body.callToAction : null,
      verifiedProductFacts: facts,
      layoutId,
      aspectRatio,
      createdBy: access.sessionUser.id,
      backgroundStyle: typeof body.backgroundStyle === "string" ? body.backgroundStyle : null,
      backgroundPlateUrl:
        typeof body.backgroundPlateUrl === "string" ? body.backgroundPlateUrl : null,
    });

    const created = await insertCreativeDocument({
      companyId: access.companyId,
      document,
      createdBy: access.sessionUser.id,
    });
    return apiSuccess({ document: created, reused: false }, 201);
  } catch (error) {
    return creativeApiError(error);
  }
}
