"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";

export function CreativeFromPostRedirect({
  companySlug,
  postId,
}: {
  companySlug: string;
  postId: string;
}) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const started = useRef(false);

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    async function openDraft() {
      const response = await fetch("/api/creative/documents", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ postId }),
      });
      const payload = (await response.json()) as {
        data?: { document: { id: string }; reused?: boolean };
        error?: string;
      };
      if (!response.ok || payload.error || !payload.data) {
        setError(payload.error ?? "Could not reconstruct this advertisement.");
        return;
      }
      router.replace(
        `/dashboard/${companySlug}/creative/${payload.data.document.id}`
      );
    }
    void openDraft();
  }, [companySlug, postId, router]);

  return (
    <div className="surface-card p-6 text-sm text-muted-foreground">
      {error ??
        "Reconstructing an editable draft. Live artwork and approvals stay unchanged."}
    </div>
  );
}
