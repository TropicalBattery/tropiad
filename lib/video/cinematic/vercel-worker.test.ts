import fs from "fs";
import os from "os";
import path from "path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  assertPublishingAllowed,
  isPreviewDeployment,
  isPublishingEnabled,
} from "@/lib/api/demo-mode";
import {
  cleanupStaleCinematicTempDirs,
  JobAlreadyLeasedError,
  LeaseLostError,
  runCinematicVideoPipeline,
  type CinematicArtifactStore,
  type CinematicJobRepository,
} from "@/lib/video/cinematic/pipeline";
import {
  configureKokoroTransformersEnv,
  resolveKokoroCacheDir,
  resolveLicensedMusicTrack,
} from "@/lib/video/cinematic/providers";

const mockFrom = vi.fn();
const mockSchema = vi.fn(() => ({ from: mockFrom }));
const mockExecuteCinematicVideoForPost = vi.fn();

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    schema: mockSchema,
    from: mockFrom,
  }),
}));

vi.mock("@/lib/video/cinematic/runner", () => ({
  executeCinematicVideoForPost: (...args: unknown[]) =>
    mockExecuteCinematicVideoForPost(...args),
}));

import * as advanceRunsRoute from "@/app/api/cron/advance-runs/route";
import * as videoWorkerRoute from "@/app/api/internal/video-worker/route";

const ENV_KEYS = [
  "CRON_SECRET",
  "VERCEL_ENV",
  "TROPIAD_ALLOW_PREVIEW_JOBS",
  "TROPIAD_DEMO_MODE",
  "TROPIAD_PUBLISHING_ENABLED",
  "CREATIVE_VIDEO_ENABLED",
  "KOKORO_CACHE_DIR",
  "HF_HOME",
  "CINEMATIC_MUSIC_PATH",
] as const;

const savedEnv: Partial<Record<(typeof ENV_KEYS)[number], string | undefined>> =
  {};

beforeEach(() => {
  for (const key of ENV_KEYS) {
    savedEnv[key] = process.env[key];
    delete process.env[key];
  }
  mockFrom.mockReset();
  mockSchema.mockClear();
  mockExecuteCinematicVideoForPost.mockReset();
});

afterEach(() => {
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = savedEnv[key];
    }
  }
});

describe("Vercel cinematic video packaging & safety safeguards", () => {
  it("resolves packaged licensed music from assets/audio/Inspired.mp3 with CC BY 4.0 attribution", () => {
    const track = resolveLicensedMusicTrack();
    expect(track).not.toBeNull();
    expect(track!.filePath.replace(/\\/g, "/")).toMatch(
      /assets\/audio\/Inspired\.mp3$/
    );
    expect(track!.composer).toContain("Kevin MacLeod");
    expect(track!.license).toContain("CC BY 4.0");
    expect(fs.existsSync(path.resolve(process.cwd(), "assets/audio/ATTRIBUTION.txt"))).toBe(true);
  });

  it("configures Kokoro Transformers cacheDir inside writable os.tmpdir()", () => {
    const customTmp = path.join(
      os.tmpdir(),
      `tropiad-hf-test-${Date.now()}`
    );
    try {
      const resolvedDefault = resolveKokoroCacheDir();
      expect(resolvedDefault.startsWith(os.tmpdir())).toBe(true);
      expect(fs.existsSync(resolvedDefault)).toBe(true);

      const fakeHfEnv: { env: { cacheDir?: string; useFSCache?: boolean } } = {
        env: {},
      };
      const configured = configureKokoroTransformersEnv(fakeHfEnv, customTmp);
      expect(configured).toBe(customTmp);
      expect(fakeHfEnv.env.cacheDir).toBe(customTmp);
      expect(fakeHfEnv.env.useFSCache).toBe(true);
      expect(fs.existsSync(customTmp)).toBe(true);
    } finally {
      fs.rmSync(customTmp, { recursive: true, force: true });
    }
  });

  it("cleans up auto-created pipeline workDir in finally even on failure, and sweeps only stale temp dirs", async () => {
    const beforeDirs = new Set(
      fs
        .readdirSync(os.tmpdir())
        .filter((n) => n.startsWith("tropiad-cinematic-cleanme1-"))
    );

    const artifactStore: CinematicArtifactStore = {
      uploadFile: vi.fn(),
      downloadFile: vi.fn().mockResolvedValue(false),
    };
    const jobRepo: CinematicJobRepository = {
      getCampaignCommittedCredits: vi.fn().mockResolvedValue(0),
      saveProgress: vi.fn().mockResolvedValue(undefined),
      finishJob: vi.fn().mockResolvedValue(undefined),
    };

    const result = await runCinematicVideoPipeline(
      {
        jobId: "job-cleanup-1",
        leaseToken: "lease-cleanup-1",
        postId: "cleanme1-0000-0000-0000-000000000000",
        companyId: "company-1",
        companyName: "Tropical Battery",
        runId: "run-1",
        platform: "instagram",
        concept: "Morning start commercial",
        caption: "Power up.",
        contentCategory: "overstock",
        isOverstock: true,
        product: null,
        productImageBuffer: null,
        promotion: null,
      },
      {
        artifactStore,
        jobRepo,
        claudeInvoker: async () => {
          throw new Error("Simulated storyboard interruption");
        },
      }
    );

    expect(result.status).toBe("failed");
    const afterDirs = fs
      .readdirSync(os.tmpdir())
      .filter((n) => n.startsWith("tropiad-cinematic-cleanme1-"));
    expect(afterDirs.filter((d) => !beforeDirs.has(d))).toHaveLength(0);

    // Verify stale temp dir sweeper removes old dirs but preserves fresh ones
    const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), "tropiad-sweep-test-"));
    try {
      const staleDir = path.join(sandbox, "tropiad-cinematic-stale01");
      const freshDir = path.join(sandbox, "tropiad-cinematic-fresh01");
      fs.mkdirSync(staleDir);
      fs.mkdirSync(freshDir);
      const oldTime = new Date(Date.now() - 60 * 60 * 1000);
      fs.utimesSync(staleDir, oldTime, oldTime);

      const removed = cleanupStaleCinematicTempDirs(45 * 60 * 1000, sandbox);
      expect(removed).toBe(1);
      expect(fs.existsSync(staleDir)).toBe(false);
      expect(fs.existsSync(freshDir)).toBe(true);
    } finally {
      fs.rmSync(sandbox, { recursive: true, force: true });
    }
  });

  it("blocks Preview deployments from publishing and background production jobs", async () => {
    process.env.VERCEL_ENV = "preview";
    process.env.CRON_SECRET = "test-cron-secret";
    process.env.TROPIAD_PUBLISHING_ENABLED = "true";

    expect(isPreviewDeployment()).toBe(true);
    expect(isPublishingEnabled()).toBe(false);
    expect(() => assertPublishingAllowed()).toThrow(/Preview deployment/i);

    expect(videoWorkerRoute.runtime).toBe("nodejs");
    expect(videoWorkerRoute.maxDuration).toBe(800);

    const res = await videoWorkerRoute.GET(
      new Request("https://preview.vercel.app/api/internal/video-worker", {
        headers: { authorization: "Bearer test-cron-secret" },
      })
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data.previewBlocked).toBe(true);
    expect(body.data.reason).toBe("preview_deployment_blocked");
    expect(mockFrom).not.toHaveBeenCalled();

    const cronRes = await advanceRunsRoute.GET(
      new Request("https://preview.vercel.app/api/cron/advance-runs", {
        headers: { authorization: "Bearer test-cron-secret" },
      })
    );
    expect(cronRes.status).toBe(200);
    const cronBody = await cronRes.json();
    expect(cronBody.data.previewBlocked).toBe(true);
  });

  it("enforces Bearer CRON_SECRET auth and DB-level concurrency gate on /api/internal/video-worker", async () => {
    process.env.CRON_SECRET = "prod-secret-xyz";
    process.env.VERCEL_ENV = "production";
    process.env.CREATIVE_VIDEO_ENABLED = "true";

    // 1. Unauthorized call fails closed with 401
    const unauth = await videoWorkerRoute.GET(
      new Request("https://tropiad.vercel.app/api/internal/video-worker")
    );
    expect(unauth.status).toBe(401);

    // 2. Active in-progress job (including composing_scenes, planning, rendering, etc.) with valid lease blocks concurrent pickup
    const activeChain = {
      select: vi.fn().mockReturnThis(),
      eq: vi.fn().mockReturnThis(),
      in: vi.fn().mockReturnThis(),
      gt: vi.fn().mockReturnThis(),
      limit: vi.fn().mockResolvedValue({
        data: [
          {
            id: "active-job-1",
            post_id: "post-1",
            state: "composing_scenes",
            lease_expires_at: new Date(Date.now() + 240_000).toISOString(),
          },
        ],
        error: null,
      }),
    };
    mockFrom.mockReturnValueOnce(activeChain);

    const busyRes = await videoWorkerRoute.POST(
      new Request("https://tropiad.vercel.app/api/internal/video-worker", {
        method: "POST",
        headers: { authorization: "Bearer prod-secret-xyz" },
      })
    );
    expect(busyRes.status).toBe(200);
    const busyBody = await busyRes.json();
    expect(busyBody.data.busy).toBe(true);
    expect(busyBody.data.reason).toBe("active_render_in_progress");
    expect(activeChain.in).toHaveBeenCalledWith("state", [
      "planning",
      "composing_scenes",
      "rendering",
      "validating",
      "uploading",
    ]);
    expect(mockExecuteCinematicVideoForPost).not.toHaveBeenCalled();

    // 3. Atomic claim race (JobAlreadyLeasedError) skips cleanly without HTTP 500
    const noActiveChain = {
      select: vi.fn().mockReturnThis(),
      eq: vi.fn().mockReturnThis(),
      in: vi.fn().mockReturnThis(),
      gt: vi.fn().mockReturnThis(),
      limit: vi.fn().mockResolvedValue({ data: [], error: null }),
    };
    const pendingChain = {
      select: vi.fn().mockReturnThis(),
      eq: vi.fn().mockReturnThis(),
      or: vi.fn().mockReturnThis(),
      order: vi.fn().mockReturnThis(),
      limit: vi.fn().mockResolvedValue({
        data: [{ id: "job-race-1", post_id: "post-race-1", state: "pending" }],
        error: null,
      }),
    };
    mockFrom.mockReturnValueOnce(noActiveChain).mockReturnValueOnce(pendingChain);
    mockExecuteCinematicVideoForPost.mockRejectedValueOnce(
      new JobAlreadyLeasedError("job-race-1")
    );

    const raceRes = await videoWorkerRoute.GET(
      new Request("https://tropiad.vercel.app/api/internal/video-worker", {
        headers: { authorization: "Bearer prod-secret-xyz" },
      })
    );
    expect(raceRes.status).toBe(200);
    const raceBody = await raceRes.json();
    expect(raceBody.data.skipped).toBe(true);
    expect(raceBody.data.reason).toBe("already_leased");

    // 4. Stale lease loss during execution skips cleanly without HTTP 500
    mockFrom.mockReturnValueOnce(noActiveChain).mockReturnValueOnce(pendingChain);
    mockExecuteCinematicVideoForPost.mockRejectedValueOnce(
      new LeaseLostError("job-race-1", "stale-lease-token")
    );
    const leaseRes = await videoWorkerRoute.GET(
      new Request("https://tropiad.vercel.app/api/internal/video-worker", {
        headers: { authorization: "Bearer prod-secret-xyz" },
      })
    );
    expect(leaseRes.status).toBe(200);
    const leaseBody = await leaseRes.json();
    expect(leaseBody.data.skipped).toBe(true);
    expect(leaseBody.data.reason).toBe("already_leased");
  });
});
