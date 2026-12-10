"use client";

import { useCampaignGeneration } from "@/lib/hooks/use-campaign-generation";

/**
 * Backward-compatible wrapper around persistent campaign generation.
 * Loading label remains "Starting campaign…" — not the content status "Generating".
 */
export function useRunNowPipeline(
  companySlug: string,
  options: { onComplete?: () => void | Promise<void> } = {}
) {
  const { starting, startCampaign } = useCampaignGeneration(companySlug, {
    onIdeasReady: options.onComplete,
    enabled: true,
  });

  return { running: starting, runNow: startCampaign };
}
