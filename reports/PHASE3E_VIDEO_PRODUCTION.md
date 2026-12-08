# Phase 3E — Video production redesign (investigation + safe posture)

**Status:** Investigation complete. **No chargeable generation executed.**  
**Capability remains disabled:** `CREATIVE_VIDEO_ENABLED` defaults to `false`.

## Problem
Configured Veo preview models return model-not-found / retired errors. Retrying unavailable models is blocked by the capability gate.

## Option A — Programmatic animated videos
**Approach:** Ken Burns / pan-zoom over existing product or AI stills + text overlays + brand mark + optional licensed audio.

| Factor | Assessment |
|--------|------------|
| Cost | Free/local using Sharp + FFmpeg-style tooling |
| Quality | Acceptable for simple branded motion ads |
| Vercel Hobby | **Poor fit** — FFmpeg binaries, memory, and render duration exceed reliable serverless budgets |
| Local/desktop | Viable offline or via durable worker outside this repo’s Hobby deployment |
| Recommendation | Do **not** ship as Vercel serverless path without a durable queue/worker |

## Option B — AI-generated video (current Gemini landscape, Dec 2026)
| Option | Notes |
|--------|-------|
| Retired | Gemini API Veo 3.1 **preview** shut down (Oct 22, 2026). Do not retry those IDs. |
| Gemini API replacement | `gemini-omni-1.2-flash` (Gemini Omni Flash) — text/image → video, native audio, conversational edit via Interactions API |
| Enterprise Veo GA | `veo-3.1-generate-001` / fast / lite on Gemini Enterprise Agent Platform (provisioned; not free Hobby) |
| Pricing | Paid; Omni Flash billed per output tokens (documented lower rates vs prior Omni 1.1). **Requires separate authorization before enablement.** |
| Async | Provider operation / interaction ids required; bounded polling + deadlines mandatory |
| Commercial use | Subject to Google AI / Enterprise terms — confirm before production ads |

**Recommendation for tropiAd now:** keep video disabled until you authorize either (1) paid Omni/Enterprise integration with durable async jobs, or (2) an offline/programmatic render worker.

## Creatomate
Existing branding compose is synchronous and can exceed Vercel `maxDuration` (Hobby 60s). Even after a working source video path exists, branding must move to durable poll/resume (already partially modeled for raw `video_url` without branded URL).

## Reliability requirements (when re-enabled)
- Durable job state + provider operation ids
- Bounded polling + completion deadlines
- Classified errors (`lib/production/errors.ts`)
- Partial artifact preservation (raw video ≠ ready)
- Separate branding stage; never mark unbranded video ready
- Accurate cost tracking
- Safe retry that does not duplicate paid submissions (claim/ambiguous tokens)

## Proposed path (awaiting your approval)
1. Keep `CREATIVE_VIDEO_ENABLED=false` in all environments.
2. **Preferred zero-extra-cost path:** programmatic FFmpeg Ken Burns from existing product / Cloudflare stills (local worker first; optional short-clip Vercel route later). Detail: `reports/PHASE3_LOCAL_ACCEPTANCE_PREP.md` §5.
3. Prefer **Gemini Omni Flash** only after explicit paid authorization + Interactions API wiring.
4. Move branding/poll off the request path.
5. No new subscriptions or providers without approval.

## Local prototype (2026-12-08)
Three silent 9:16 H.264 samples rendered locally with `ffmpeg-static` + Sharp — **no paid APIs**:
- `reports/phase3-acceptance/video/01-product-showcase.mp4` (~12.8s)
- `reports/phase3-acceptance/video/02-lifestyle-reel.mp4` (~13.4s)
- `reports/phase3-acceptance/video/03-educational-ad.mp4` (~12.8s)

Metrics + Vercel fit: `reports/phase3-acceptance/video/metrics.json`  
Binary ~79 MB; encode ~6–7s per clip; production flag remains disabled.

## API costs this phase
**$0** — investigation, gates, and local FFmpeg prototype only; no chargeable generation calls.
