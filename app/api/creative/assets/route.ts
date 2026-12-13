import { requireAppSession } from "@/lib/api/require-post-access";
import { apiSuccess } from "@/lib/api/response";
import { creativeApiError } from "@/lib/creative/document/api";
import { loadCompanyBrand } from "@/lib/creative/document/store";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

export async function GET() {
  const access = await requireAppSession("workspace.view");
  if (!access.ok) return access.response;
  try {
    const admin = createAdminClient();
    const brand = await loadCompanyBrand(access.companyId);
    const { data: photos, error } = await admin
      .from("product_photos")
      .select(
        "id, name, sku, photo_url, optimized_url, thumbnail_url, mime_type, has_transparency, active, match_status, role"
      )
      .eq("company_id", access.companyId)
      .eq("active", true)
      .eq("match_status", "confirmed")
      .order("created_at", { ascending: false })
      .limit(80);
    if (error) throw new Error(error.message);

    const { data: posts } = await admin
      .from("posts")
      .select("id, image_url, concept, content_type, aspect_ratio, creative_brief")
      .eq("company_id", access.companyId)
      .not("image_url", "is", null)
      .order("updated_at", { ascending: false })
      .limit(24);

    const backgrounds: Array<{ postId: string; url: string; label: string }> = [];
    for (const post of (posts ?? []).filter(
      (row) => row.content_type.trim().toLowerCase() === "image"
    )) {
      const folder = `${access.companyId}/${post.id}`;
      const listed = await admin.storage.from("post-media").list(folder, { limit: 40 });
      const plate = (listed.data ?? []).find((file) =>
        /^ai-plate-.*\.(jpg|jpeg|png|webp)$/i.test(file.name)
      );
      if (plate) {
        backgrounds.push({
          postId: post.id,
          url: admin.storage.from("post-media").getPublicUrl(`${folder}/${plate.name}`).data
            .publicUrl,
          label: post.concept?.slice(0, 48) || plate.name,
        });
      }
    }

    return apiSuccess({
      brand: {
        logoUrl: brand.logo_url,
        primary: brand.primary_color,
        secondary: brand.secondary_color,
        accent: brand.accent_color,
      },
      photos: photos ?? [],
      backgrounds,
      programmaticBackgrounds: [
        "clean_light_studio",
        "warm_retail",
        "premium_studio",
        "dark_industrial",
        "seasonal_holiday",
        "fleet_b2b_grid",
        "edu_infographic",
        "brand_awareness_typo",
        "spotlight",
        "minimal_editorial",
        "abstract_energy",
        "product_podium",
      ],
    });
  } catch (error) {
    return creativeApiError(error);
  }
}
