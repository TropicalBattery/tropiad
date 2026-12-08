# Phase 3C — Production reliability and recovery

**Status:** Complete for local controls; long-running serverless gaps documented.

## Completed
- Error classification in `lib/production/errors.ts` with durable `error_code` (migration prepared).
- Production stage model in `lib/production/progress.ts` (no invented percentages); format-specific stages shown in Content Detail.
- Run completion fix: `content_runs` no longer advances to `gate2_pending` while posts remain `producing`.
- Failed posts retain captions/prompts/media; retry routes preserve successful stages where planned.
- Demo mode: automation paused messaging distinct from hard failure (`waiting` vs `needs_attention`).
- Ambiguous generation tokens block duplicate paid submission.
- Video remains capability-gated (`CREATIVE_VIDEO_ENABLED` default false).

## Primary files
- `lib/production/errors.ts`, `lib/production/progress.ts`
- `lib/agents/visual.ts` (`markPostFailed` + classified codes)
- `lib/agents/run-processor.ts` (terminal-only run advancement)
- `components/workspace/ProductionProgress.tsx`
- `app/api/posts/[id]/retry-production/route.ts`

## Unresolved limitations
- Creatomate branding can exceed Vercel Hobby `maxDuration` (60s) — needs durable poll/off-request work, not new paid infra in this phase.
- Image still production claim is stage-based (not the full video claim token path); acceptable for non-paid composition but worth unifying later.
- `error_code` soft-fails until migration is applied.

## Migrations
`error_code` column in consolidated Phase 3 SQL.

## API costs
None (no chargeable generation in this workstream).
