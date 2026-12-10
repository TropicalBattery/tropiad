import { apiError, apiSuccess } from "@/lib/api/response";
import { requirePostMutationAccess } from "@/lib/api/require-post-access";
import {
  isCarouselProductionEnabled,
  carouselUnavailableMessage,
} from "@/lib/creative/capabilities";
import { retryCarouselSlide } from "@/lib/creative/carousel/produce";

export const maxDuration = 300;

type RouteContext = {
  params: { id: string };
};

/**
 * Retry a single failed carousel slide without regenerating successful slides.
 */
export async function POST(request: Request, { params }: RouteContext) {
  try {
    if (!isCarouselProductionEnabled()) {
      return apiError(carouselUnavailableMessage(), 403);
    }

    const access = await requirePostMutationAccess(params.id);
    if (!access.ok) {
      return access.response;
    }

    const body = (await request.json().catch(() => null)) as {
      slideIndex?: number;
    } | null;
    const slideIndex = body?.slideIndex;
    if (
      typeof slideIndex !== "number" ||
      !Number.isInteger(slideIndex) ||
      slideIndex < 0
    ) {
      return apiError("slideIndex (non-negative integer) is required.", 400);
    }

    const post = access.post;
    if (post.content_type.trim().toLowerCase() !== "carousel") {
      return apiError("Post is not a carousel.", 400);
    }

    const result = await retryCarouselSlide({
      postId: post.id,
      companyId: access.companyId,
      slideIndex,
      concept: post.concept ?? "Tropical Battery",
    });

    return apiSuccess({ imageUrl: result.imageUrl, slideIndex });
  } catch (error) {
    return apiError(
      error instanceof Error ? error.message : "Carousel slide retry failed.",
      500
    );
  }
}
