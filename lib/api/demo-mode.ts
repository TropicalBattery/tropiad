/**
 * Central demo / publishing safety flags.
 * Keep cron, publish, and recovery paths aligned with these helpers.
 */

export function isDemoMode(): boolean {
  return process.env.TROPIAD_DEMO_MODE === "true";
}

export function isPublishingEnabled(): boolean {
  if (isDemoMode()) {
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
  if (process.env.TROPIAD_PUBLISHING_ENABLED === "false") {
    throw new Error(
      "Publishing disabled: TROPIAD_PUBLISHING_ENABLED=false."
    );
  }
}

export function demoAutomationPausedMessage(): string {
  return "Demo mode is on — automated runs, video polling, and publishing are paused. Creative review and approval still work.";
}
