/**
 * Versioned Creative Center asset paths inside the existing post-media bucket.
 * Live post.image_url must not change until a validated version is submitted.
 */

export const CREATIVE_MEDIA_BUCKET = "post-media";

export function creativeDraftStoragePath(params: {
  companyId: string;
  documentId: string;
  revision: number;
  kind: "preview" | "final";
  fingerprint?: string;
}): string {
  const suffix = params.fingerprint ? `-${params.fingerprint}` : "";
  return `${params.companyId}/creative/${params.documentId}/v${params.revision}-${params.kind}${suffix}.jpg`;
}

export function canPromoteCreativeVersionToPost(params: {
  rendered: boolean;
  validated: boolean;
  explicitlySubmitted: boolean;
}): boolean {
  return params.rendered && params.validated && params.explicitlySubmitted;
}
