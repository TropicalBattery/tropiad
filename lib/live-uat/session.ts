import { randomUUID } from "crypto";
import { mkdirSync, readFileSync, writeFileSync, existsSync } from "fs";
import { resolve } from "path";

import type { TrendBrief } from "@/lib/agents/types";
import { getActiveLiveUatProfile } from "@/lib/live-uat/constants";
import type { LiveUatBudgetState } from "@/lib/live-uat/budget";

export type LiveUatSessionStatus =
  | "idle"
  | "running_trend"
  | "trend_complete"
  | "running_ideation"
  | "concepts_ready"
  | "producing"
  | "review"
  | "failed"
  | "stopped";

export type LiveUatSession = {
  id: string;
  createdAt: string;
  updatedAt: string;
  status: LiveUatSessionStatus;
  authorized: boolean;
  profileId?: string;
  trendBrief: TrendBrief | null;
  /** True when resume used brand-fallback angles because live trend text was lost. */
  trendRecoveredViaFallback?: boolean;
  postIds: string[];
  events: Array<{ at: string; message: string }>;
  budget: LiveUatBudgetState | null;
  lastError?: string | null;
  rawArtifactPaths?: {
    trend_research?: string | null;
    ideation?: string | null;
  };
};

function sessionPath(): string {
  const profile = getActiveLiveUatProfile();
  return resolve(process.cwd(), profile.dir, "session.json");
}

export function readLiveUatSession(): LiveUatSession | null {
  try {
    const path = sessionPath();
    if (!existsSync(path)) return null;
    return JSON.parse(readFileSync(path, "utf8")) as LiveUatSession;
  } catch {
    return null;
  }
}

export function writeLiveUatSession(session: LiveUatSession): void {
  const profile = getActiveLiveUatProfile();
  mkdirSync(resolve(process.cwd(), profile.dir), { recursive: true });
  writeFileSync(sessionPath(), JSON.stringify(session, null, 2));
}

export function appendLiveUatEvent(message: string): LiveUatSession | null {
  const session = readLiveUatSession();
  if (!session) return null;
  session.events.push({ at: new Date().toISOString(), message });
  session.updatedAt = new Date().toISOString();
  writeLiveUatSession(session);
  return session;
}

export function isLiveUatChargeAuthorized(): boolean {
  return process.env.CREATIVE_LIVE_UAT_AUTHORIZED === "true";
}

export function createEmptyLiveUatSession(
  partial?: Partial<LiveUatSession>
): LiveUatSession {
  const now = new Date().toISOString();
  const profile = getActiveLiveUatProfile();
  return {
    id: partial?.id ?? randomUUID(),
    createdAt: partial?.createdAt ?? now,
    updatedAt: now,
    status: partial?.status ?? "idle",
    authorized: partial?.authorized ?? true,
    profileId: partial?.profileId ?? profile.id,
    trendBrief: partial?.trendBrief ?? null,
    trendRecoveredViaFallback: partial?.trendRecoveredViaFallback ?? false,
    postIds: partial?.postIds ?? [],
    events: partial?.events ?? [],
    budget: partial?.budget ?? null,
    lastError: partial?.lastError ?? null,
    rawArtifactPaths: partial?.rawArtifactPaths ?? {},
  };
}
