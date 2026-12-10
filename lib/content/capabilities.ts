/**
 * Workspace capability flags resolved on the server and passed to client
 * components. Never read server-only env vars inside hydrated UI helpers.
 */

export type WorkspaceCapabilities = {
  videoProductionEnabled: boolean;
  carouselProductionEnabled: boolean;
  /** Local controlled UAT: show marker-tagged posts in Content Workspace. */
  showControlledUat: boolean;
};

export const DEFAULT_WORKSPACE_CAPABILITIES: WorkspaceCapabilities = {
  videoProductionEnabled: false,
  carouselProductionEnabled: false,
  showControlledUat: false,
};

function envFlag(name: string, defaultValue: boolean): boolean {
  const raw = process.env[name];
  if (raw == null || raw.trim() === "") {
    return defaultValue;
  }
  const normalized = raw.trim().toLowerCase();
  if (["1", "true", "yes", "on"].includes(normalized)) {
    return true;
  }
  if (["0", "false", "no", "off"].includes(normalized)) {
    return false;
  }
  return defaultValue;
}

/** Server-only: resolve capability flags from process env. */
export function resolveWorkspaceCapabilities(): WorkspaceCapabilities {
  const showControlledUat =
    process.env.NODE_ENV !== "production" &&
    (envFlag("PHASE3_CONTROLLED_UAT", false) ||
      envFlag("PHASE3_WORKSPACE_UAT", false));

  return {
    videoProductionEnabled: envFlag("CREATIVE_VIDEO_ENABLED", false),
    carouselProductionEnabled: envFlag("CREATIVE_CAROUSEL_ENABLED", false),
    showControlledUat,
  };
}
