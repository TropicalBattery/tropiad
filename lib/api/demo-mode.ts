/**
 * Central demo / preview / publishing safety flags.
 * Keep cron, video worker, publish, and recovery paths aligned with these helpers.
 */

export function isDemoMode(): boolean {
  return process.env.TROPIAD_DEMO_MODE === "true";
}

/**
 * Block Vercel Preview deployments from processing genuine production campaign
 * jobs, invoking paid video workers, or publishing to live social channels
 * unless explicitly opted in via TROPIAD_ALLOW_PREVIEW_JOBS=true.
 */
export function isPreviewDeployment(): boolean {
  return (
    process.env.VERCEL_ENV === "preview" &&
    process.env.TROPIAD_ALLOW_PREVIEW_JOBS !== "true"
  );
}

export function previewDeploymentBlockedMessage(): string {
  return "Preview deployment protection is active (VERCEL_ENV=preview) — production campaign jobs, video rendering, and live social publishing are blocked.";
}

export function isPublishingEnabled(): boolean {
  if (isDemoMode() || isPreviewDeployment()) {
    return false;
  }
  return process.env.TROPIAD_PUBLISHING_ENABLED !== "false";
}

export function assertPublishingAllowed(): void {
  if (isDemoMode()) {
    throw new Error(
      "Publishing disabled: TROPIAD_DEMO_MODE=true (automation and Zernio publish are paused)."
    );
  }
  if (isPreviewDeployment()) {
    throw new Error(
      "Publishing disabled on Vercel Preview deployment (VERCEL_ENV=preview)."
    );
  }
  if (process.env.TROPIAD_PUBLISHING_ENABLED === "false") {
    throw new Error(
      "Publishing disabled: TROPIAD_PUBLISHING_ENABLED=false."
    );
  }
}

export function demoAutomationPausedMessage(): string {
  return "Demo mode is on — automated runs, video polling, and publishing are paused. Creative review and approval still work.";
}
