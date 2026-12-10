import fs from "fs";
import os from "os";
import path from "path";
import sharp from "sharp";

import {
  DEFAULT_VOICEOVER_CONFIG,
  KIE_CLIP_DURATION_SEC,
  KIE_CLIP_RESOLUTION,
  KIE_DEFAULT_MODEL,
  KIE_PUBLISHED_CREDITS_PER_CLIP,
  type VoiceoverConfig,
} from "@/lib/video/cinematic/types";

export interface ReferenceImageProvider {
  generateReferenceImage(params: {
    prompt: string;
    sceneNumber: number;
    outputPath: string;
  }): Promise<{
    outputPath: string;
    width: number;
    height: number;
    estimatedNeurons: number;
    freeTier: boolean;
  }>;
}

export type KieTaskState =
  | "waiting"
  | "queuing"
  | "generating"
  | "success"
  | "fail";

export type KieTaskRecord = {
  taskId: string;
  state: KieTaskState;
  videoUrl: string | null;
  costTimeSec: number | null;
  creditsConsumedApi: number | null;
  failCode: string | null;
  failMsg: string | null;
};

export interface KieVideoProvider {
  readonly model: string;
  readonly expectedCreditsPerClip: number;
  getCreditBalance(): Promise<number>;
  uploadReferenceImage(filePath: string, fileName: string): Promise<string>;
  createVideoTask(params: {
    imageUrl: string;
    prompt: string;
    resolution: "720p";
    durationSec: 5;
  }): Promise<{ taskId: string }>;
  getTaskStatus(taskId: string): Promise<KieTaskRecord>;
  downloadVideo(videoUrl: string, outputPath: string): Promise<{ bytes: number }>;
}

export interface VoiceoverProvider {
  readonly engine: "kokoro" | "authorized_brand_voice";
  synthesizeLine(params: {
    text: string;
    outputPath: string;
    config?: Partial<VoiceoverConfig>;
  }): Promise<{
    outputPath: string;
    durationSec: number;
    normalizedText: string;
    voiceId: string;
  }>;
}

export type LicensedMusicTrack = {
  id: string;
  title: string;
  composer: string;
  isrc: string;
  license: string;
  attributionLine: string;
  startOffsetSec: number;
  filePath: string;
};

/**
 * Apply pronunciation rules so automotive SKUs & abbreviations (e.g. DIN-66,
 * 17PL, 12V, CCA, DOT4) are articulated clearly by Kokoro TTS.
 */
export function applyPronunciationRules(
  text: string,
  customMap?: Record<string, string>
): string {
  const map: Record<string, string> = {
    ...DEFAULT_VOICEOVER_CONFIG.pronunciationMap,
    ...(customMap ?? {}),
  };
  let out = text;
  // Sort longest keys first so "DIN-66" matches before shorter tokens
  const keys = Object.keys(map).sort((a, b) => b.length - a.length);
  for (const key of keys) {
    const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const regex = new RegExp(`\\b${escaped}\\b`, "gi");
    out = out.replace(regex, map[key]);
  }
  return out;
}

export function readWavDurationSec(wavPath: string): number {
  const buf = fs.readFileSync(wavPath);
  if (buf.length < 44) {
    throw new Error(`Invalid WAV file (too small): ${wavPath}`);
  }
  const sampleRate = buf.readUInt32LE(24);
  const channels = buf.readUInt16LE(22);
  const bitsPerSample = buf.readUInt16LE(34);
  let offset = 12;
  while (offset < buf.length - 8) {
    const chunkId = buf.toString("ascii", offset, offset + 4);
    const chunkSize = buf.readUInt32LE(offset + 4);
    if (chunkId === "data") {
      const bytesPerSec = sampleRate * channels * (bitsPerSample / 8);
      if (bytesPerSec <= 0) break;
      return Number((chunkSize / bytesPerSec).toFixed(3));
    }
    offset += 8 + chunkSize;
  }
  throw new Error(`Could not locate WAV data chunk in ${wavPath}`);
}

export class CloudflareFreeReferenceProvider implements ReferenceImageProvider {
  private readonly model =
    process.env.CREATIVE_CLOUDFLARE_MODEL?.trim() ||
    "@cf/black-forest-labs/flux-1-schnell";
  private readonly steps = Math.min(
    8,
    Math.max(1, Number(process.env.CREATIVE_CLOUDFLARE_STEPS ?? "4") || 4)
  );

  async generateReferenceImage(params: {
    prompt: string;
    sceneNumber: number;
    outputPath: string;
  }) {
    if (process.env.CREATIVE_CLOUDFLARE_FREE_ONLY === "false") {
      throw new Error(
        "Cloudflare paid mode is forbidden for cinematic video reference generation; free tier only."
      );
    }
    const accountId = process.env.CLOUDFLARE_ACCOUNT_ID?.trim();
    const token = process.env.CLOUDFLARE_API_TOKEN?.trim();
    if (!accountId || !token) {
      throw new Error("CLOUDFLARE_ACCOUNT_ID or CLOUDFLARE_API_TOKEN missing.");
    }

    const endpoint = `https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/run/${this.model}`;
    const safePrompt = `${params.prompt}. Vertical 9:16 commercial photography, natural cinematic lighting, NO text, NO logos, NO watermarks, NO battery packaging.`;
    const res = await fetch(endpoint, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        prompt: safePrompt,
        steps: this.steps,
      }),
    });

    if (!res.ok) {
      const body = await res.text();
      throw new Error(
        `Cloudflare reference image failed (${res.status}): ${body.slice(0, 260)}`
      );
    }

    const ct = res.headers.get("content-type") ?? "";
    let rawBuf: Buffer;
    if (ct.includes("application/json")) {
      const json = (await res.json()) as { result?: { image?: string } };
      if (!json.result?.image) {
        throw new Error("Cloudflare returned JSON without result.image.");
      }
      rawBuf = Buffer.from(json.result.image, "base64");
    } else {
      rawBuf = Buffer.from(await res.arrayBuffer());
    }

    fs.mkdirSync(path.dirname(params.outputPath), { recursive: true });
    await sharp(rawBuf)
      .resize(720, 1280, { fit: "cover", position: "attention" })
      .png({ compressionLevel: 6 })
      .toFile(params.outputPath);

    const tiles = Math.ceil((1024 * 1024) / (512 * 512));
    const estimatedNeurons = Number((tiles * 4.8 + this.steps * 9.6).toFixed(2));
    return {
      outputPath: params.outputPath,
      width: 720,
      height: 1280,
      estimatedNeurons,
      freeTier: true,
    };
  }
}

export class KieSeedanceProFastProvider implements KieVideoProvider {
  readonly model = KIE_DEFAULT_MODEL;
  readonly expectedCreditsPerClip = KIE_PUBLISHED_CREDITS_PER_CLIP;

  private getApiKey(): string {
    const key = process.env.KIE_AI_API_KEY?.trim();
    if (!key) {
      throw new Error("KIE_AI_API_KEY is missing in environment.");
    }
    return key;
  }

  async getCreditBalance(): Promise<number> {
    const res = await fetch("https://api.kie.ai/api/v1/chat/credit", {
      headers: { Authorization: `Bearer ${this.getApiKey()}` },
    });
    const json = (await res.json()) as {
      code?: number;
      msg?: string;
      data?: number;
    };
    if (!res.ok || json.code !== 200 || typeof json.data !== "number") {
      throw new Error(
        `Kie.ai credit balance check failed: ${json.msg ?? res.status}`
      );
    }
    return json.data;
  }

  async uploadReferenceImage(filePath: string, fileName: string): Promise<string> {
    const fileBuf = fs.readFileSync(filePath);
    const form = new FormData();
    form.append("file", new Blob([fileBuf], { type: "image/png" }), fileName);
    form.append("uploadPath", "tropical-battery-cinematic");
    form.append("fileName", fileName);

    const res = await fetch(
      "https://kieai.redpandaai.co/api/file-stream-upload",
      {
        method: "POST",
        headers: { Authorization: `Bearer ${this.getApiKey()}` },
        body: form,
      }
    );
    const json = (await res.json()) as {
      code?: number;
      msg?: string;
      data?: { downloadUrl?: string };
    };
    if (!res.ok || json.code !== 200 || !json.data?.downloadUrl) {
      throw new Error(
        `Kie.ai reference image upload failed: ${json.msg ?? res.status}`
      );
    }
    return json.data.downloadUrl;
  }

  async createVideoTask(params: {
    imageUrl: string;
    prompt: string;
    resolution: "720p";
    durationSec: 5;
  }): Promise<{ taskId: string }> {
    const res = await fetch("https://api.kie.ai/api/v1/jobs/createTask", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${this.getApiKey()}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: this.model,
        input: {
          prompt: params.prompt,
          image_url: params.imageUrl,
          resolution: params.resolution ?? KIE_CLIP_RESOLUTION,
          duration: String(params.durationSec ?? KIE_CLIP_DURATION_SEC),
          nsfw_checker: false,
        },
      }),
    });
    const json = (await res.json()) as {
      code?: number;
      msg?: string;
      data?: { taskId?: string };
    };
    if (!res.ok || json.code !== 200 || !json.data?.taskId) {
      throw new Error(
        `Kie.ai createTask failed (code=${json.code ?? res.status}): ${json.msg ?? "unknown error"}`
      );
    }
    return { taskId: json.data.taskId };
  }

  async getTaskStatus(taskId: string): Promise<KieTaskRecord> {
    const res = await fetch(
      `https://api.kie.ai/api/v1/jobs/recordInfo?taskId=${encodeURIComponent(taskId)}`,
      { headers: { Authorization: `Bearer ${this.getApiKey()}` } }
    );
    const json = (await res.json()) as {
      code?: number;
      msg?: string;
      data?: {
        state?: KieTaskState;
        resultJson?: string | null;
        costTime?: number | null;
        creditsConsumed?: number | null;
        failCode?: string | null;
        failMsg?: string | null;
      };
    };
    if (!res.ok || json.code !== 200 || !json.data) {
      throw new Error(
        `Kie.ai recordInfo failed for ${taskId}: ${json.msg ?? res.status}`
      );
    }
    let videoUrl: string | null = null;
    if (json.data.state === "success" && json.data.resultJson) {
      const parsed = JSON.parse(json.data.resultJson) as {
        resultUrls?: string[];
      };
      videoUrl = parsed.resultUrls?.[0] ?? null;
    }
    return {
      taskId,
      state: json.data.state ?? "waiting",
      videoUrl,
      costTimeSec: json.data.costTime ?? null,
      creditsConsumedApi: json.data.creditsConsumed ?? null,
      failCode: json.data.failCode ?? null,
      failMsg: json.data.failMsg ?? null,
    };
  }

  async downloadVideo(
    videoUrl: string,
    outputPath: string
  ): Promise<{ bytes: number }> {
    const res = await fetch(videoUrl);
    if (!res.ok) {
      throw new Error(`Failed to download Kie.ai video clip (${res.status}).`);
    }
    const buf = Buffer.from(await res.arrayBuffer());
    fs.mkdirSync(path.dirname(outputPath), { recursive: true });
    fs.writeFileSync(outputPath, buf);
    return { bytes: buf.length };
  }
}

/**
 * Resolve a writable cache directory for Hugging Face / Kokoro ONNX models.
 * Vercel Serverless mounts /var/task read-only, so defaulting to os.tmpdir()
 * ensures model weights cache safely in /tmp and reuse across warm invocations.
 */
export function resolveKokoroCacheDir(customDir?: string): string {
  const cacheDir =
    customDir?.trim() ||
    process.env.KOKORO_CACHE_DIR?.trim() ||
    process.env.HF_HOME?.trim() ||
    path.join(os.tmpdir(), "tropiad-hf-cache");
  fs.mkdirSync(cacheDir, { recursive: true });
  return cacheDir;
}

export function configureKokoroTransformersEnv(
  hfMod: {
    env?: {
      cacheDir?: string;
      useFSCache?: boolean;
    };
  },
  customDir?: string
): string {
  const cacheDir = resolveKokoroCacheDir(customDir);
  if (hfMod.env) {
    hfMod.env.cacheDir = cacheDir;
    hfMod.env.useFSCache = true;
  }
  return cacheDir;
}

/**
 * Local CPU Kokoro TTS provider (Apache-2.0, zero paid voice API).
 * Loads kokoro-js from production dependencies and caches ONNX weights in
 * Vercel's writable /tmp filesystem (configured via @huggingface/transformers env.cacheDir).
 */
export class KokoroLocalVoiceProvider implements VoiceoverProvider {
  readonly engine = "kokoro" as const;
  private ttsPromise: Promise<{
    generate: (
      text: string,
      opts: { voice: string; speed: number }
    ) => Promise<{ save: (outPath: string) => Promise<void> }>;
  }> | null = null;

  private async loadModel() {
    if (!this.ttsPromise) {
      this.ttsPromise = (async () => {
        const hfPkg = "@huggingface/transformers";
        const hfMod = (await import(/* webpackIgnore: true */ hfPkg)) as {
          env?: { cacheDir?: string; useFSCache?: boolean };
        };
        configureKokoroTransformersEnv(hfMod);

        let mod: {
          KokoroTTS?: {
            from_pretrained: (
              id: string,
              opts: { dtype: string; device: string }
            ) => Promise<{
              generate: (
                text: string,
                opts: { voice: string; speed: number }
              ) => Promise<{ save: (outPath: string) => Promise<void> }>;
            }>;
          };
        };
        try {
          const pkgName = "kokoro-js";
          mod = await import(/* webpackIgnore: true */ pkgName);
        } catch (importErr) {
          throw new Error(
            `Kokoro local TTS runtime (kokoro-js) failed to load on this host: ${
              importErr instanceof Error ? importErr.message : String(importErr)
            }`
          );
        }
        if (!mod.KokoroTTS) {
          throw new Error("kokoro-js module did not export KokoroTTS.");
        }
        return mod.KokoroTTS.from_pretrained(
          "onnx-community/Kokoro-82M-v1.0-ONNX",
          { dtype: "q8", device: "cpu" }
        );
      })();
    }
    return this.ttsPromise;
  }

  async synthesizeLine(params: {
    text: string;
    outputPath: string;
    config?: Partial<VoiceoverConfig>;
  }) {
    const voiceId = params.config?.voice ?? DEFAULT_VOICEOVER_CONFIG.voice;
    const speed = params.config?.speed ?? DEFAULT_VOICEOVER_CONFIG.speed;
    const normalizedText = applyPronunciationRules(
      params.text,
      params.config?.pronunciationMap
    );
    fs.mkdirSync(path.dirname(params.outputPath), { recursive: true });
    const tts = await this.loadModel();
    const audio = await tts.generate(normalizedText, { voice: voiceId, speed });
    await audio.save(params.outputPath);
    const durationSec = readWavDurationSec(params.outputPath);
    return {
      outputPath: params.outputPath,
      durationSec,
      normalizedText,
      voiceId,
    };
  }
}

export function resolveLicensedMusicTrack(): LicensedMusicTrack | null {
  const candidates = [
    process.env.CINEMATIC_MUSIC_PATH?.trim(),
    path.resolve(process.cwd(), "assets/audio/Inspired.mp3"),
  ].filter((p): p is string => Boolean(p));

  const found = candidates.find((p) => fs.existsSync(p));
  if (!found) return null;

  return {
    id: "incompetech-inspired",
    title: "Inspired",
    composer: "Kevin MacLeod (incompetech.com)",
    isrc: "USUAN1600022",
    license: "CC BY 4.0 (https://creativecommons.org/licenses/by/4.0/)",
    attributionLine:
      'Music: "Inspired" by Kevin MacLeod (incompetech.com) · CC BY 4.0',
    startOffsetSec: 24,
    filePath: found,
  };
}
