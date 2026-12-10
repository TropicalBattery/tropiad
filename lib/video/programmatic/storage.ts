import fs from "fs";

import { createAdminClient } from "@/lib/supabase/admin";

const BUCKET = "post-media";

/**
 * Upload V3 MP4 + thumbnail to post-media for Content Workspace playback.
 * Uses the same bucket pattern as still/carousel production.
 */
export async function uploadProgrammaticVideoArtifacts(params: {
  companyId: string;
  postId: string;
  mp4Path: string;
  thumbPath?: string | null;
}): Promise<{
  videoUrl: string;
  thumbUrl: string | null;
  videoStoragePath: string;
  thumbStoragePath: string | null;
}> {
  if (!fs.existsSync(params.mp4Path)) {
    throw new Error(`MP4 missing for upload: ${params.mp4Path}`);
  }

  const admin = createAdminClient();
  const stamp = Date.now();
  const videoStoragePath = `${params.companyId}/${params.postId}/v3-${stamp}.mp4`;
  const mp4 = fs.readFileSync(params.mp4Path);

  const { error: videoError } = await admin.storage
    .from(BUCKET)
    .upload(videoStoragePath, mp4, {
      contentType: "video/mp4",
      upsert: true,
    });
  if (videoError) {
    throw new Error(`Video upload failed: ${videoError.message}`);
  }

  const { data: videoPublic } = admin.storage
    .from(BUCKET)
    .getPublicUrl(videoStoragePath);

  let thumbUrl: string | null = null;
  let thumbStoragePath: string | null = null;
  if (params.thumbPath && fs.existsSync(params.thumbPath)) {
    thumbStoragePath = `${params.companyId}/${params.postId}/v3-${stamp}-thumb.jpg`;
    const thumb = fs.readFileSync(params.thumbPath);
    const { error: thumbError } = await admin.storage
      .from(BUCKET)
      .upload(thumbStoragePath, thumb, {
        contentType: "image/jpeg",
        upsert: true,
      });
    if (thumbError) {
      throw new Error(`Thumbnail upload failed: ${thumbError.message}`);
    }
    const { data: thumbPublic } = admin.storage
      .from(BUCKET)
      .getPublicUrl(thumbStoragePath);
    thumbUrl = thumbPublic.publicUrl;
  }

  return {
    videoUrl: videoPublic.publicUrl,
    thumbUrl,
    videoStoragePath,
    thumbStoragePath,
  };
}
