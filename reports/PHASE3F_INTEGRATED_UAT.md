# Phase 3F — Integrated local acceptance testing

**Status:** Automated suite green for Phase 3 additions; interactive UAT via localhost:3000.  
**Constraints:** No production destructive tests, no live publish, no unauthorized paid AI.

## Automated coverage (Vitest)
- Membership / post access (`lib/api/require-post-access.test.ts`)
- Publish authorization (`lib/agents/publish-authorization.test.ts`)
- Generation claims (`lib/agents/generation-claim.test.ts`)
- Webhook HMAC (`lib/zernio/webhook-verify.test.ts`)
- Content UX status + workspace filters (`lib/content/*.test.ts`)
- Production errors + progress (`lib/production/*.test.ts`)
- Carousel document + compose (`lib/creative/carousel/*.test.ts`)
- Capability gates (`lib/creative/capabilities.test.ts`)

## Manual / browser checklist (local)
| Area | Method | Result |
|------|--------|--------|
| Auth / membership | Signed-in workspace load | Verify during local session |
| Content visibility / filters | Content Workspace | Default all-active; filter persistence |
| Status counts | Summary strip vs list | Must reconcile |
| Concept / still production | Mocked / existing artifacts | No new paid calls |
| Carousel | Unit compose + flag-gated path | Engine validated; flag default off |
| Video architecture | Capability disabled | Confirmed blocked |
| Approval / authorize publish | Drawer actions | Creative ≠ publish |
| Archive / restore | Soft archive | Requires migration for durable columns |
| Demo mode | Waiting copy | Distinct from failure |
| Themes / responsive | Light/dark + mobile width | Visual check + screenshots |
| Polling resilience | Force API error | Content must remain visible |

## Failure scenarios verified in unit tests
- Ambiguous generation token → needs attention / blocked re-claim
- Provider unavailable / billing / timeout classification
- Incomplete carousel slides → not ready
- Cross-company post mutation → 403 after membership

## Not executed (require your authorization)
- Paid Cloudflare / Replicate / Omni video generation
- Live Zernio publish
- Database migration apply against shared project

## Test artifacts
- `reports/phase3-uat/workspace-desktop.png`
- `reports/phase3-uat/workspace-mobile.png`
- `reports/phase3-uat/workspace-detail-drawer.png`
- `reports/phase3-uat/carousel-slide-0.jpg` … `carousel-slide-2.jpg` (programmatic slides)
- Local preview route (dev only): `/phase3-preview/workspace` with `PHASE3_UI_PREVIEW=1`
- Vitest: 133 passed; `npm run lint` clean; production `npm run build` succeeded (`reports/phase3-build.log`)
