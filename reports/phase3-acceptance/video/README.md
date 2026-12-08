# Phase 3 FFmpeg video prototype

Generated: 2026-12-08T18:14:47.338Z  
**Paid generation:** none · **CREATIVE_VIDEO_ENABLED:** false (unchanged)

## Outputs (9:16 · 720×1280 · H.264 · silent)

| File | Duration | Size | Render time | Thumbnail |
|------|----------|------|-------------|-----------|
| `01-product-showcase.mp4` | 12.80s | 842 KB | 6.5s | `01-product-showcase-thumb.jpg` |
| `02-lifestyle-reel.mp4` | 13.43s | 975 KB | 6.9s | `02-lifestyle-reel-thumb.jpg` |
| `03-educational-ad.mp4` | 12.80s | 747 KB | 6.2s | `03-educational-ad-thumb.jpg` |

Re-run: `npx tsx scripts/phase3-ffmpeg-video-prototype.ts`

## Runtime metrics
| Metric | Value |
|--------|-------|
| FFmpeg binary (`ffmpeg-static` win32) | **78.96 MB** |
| Wall clock (3 videos) | **72.0s** |
| Node RSS during encode | ~93–113 MB |
| Observed stream | `h264` 720×1280 30fps DAR 9:16 |

Full JSON: `metrics.json`

## Licensing
- FFmpeg via `ffmpeg-static` — review `node_modules/ffmpeg-static/ffmpeg.exe.LICENSE` (LGPL-oriented redistribution).
- H.264 patent considerations may apply for commercial redistribution.
- Assets: existing Tropical Battery product photos + prior marketing stills already on disk.
- Brand: `public/tbc-logo.png`, colours `#C8102E` / `#F5A000` / `#111111`.

## Vercel evaluation (vs current deploy plan)
| Limit | Assessment |
|-------|------------|
| Bundle 250 MB | Binary ~79 MB fits if function trace stays lean |
| Hobby memory 2 GB | Short 720p clips OK; monitor under concurrency |
| Max duration ~300s | Local ~6–7s/clip ≪ limit; still prefer async jobs |
| Body 4.5 MB | Must read assets from storage URLs, not upload |
| Platform | Windows binary ≠ Linux deploy binary — install/trace Linux in CI |

**Recommendation:** Keep production video disabled until you accept sample quality. Preferred architecture: local/offline worker first, or a dedicated Vercel route with Linux `ffmpeg-static` + `serverExternalPackages` + `outputFileTracingIncludes` + durable job polling. Do not re-enable Veo/Omni/Creatomate for this path without separate approval.

## Script
`scripts/phase3-ffmpeg-video-prototype.ts` — Sharp title cards + overscale crop pan/zoom + xfade.
