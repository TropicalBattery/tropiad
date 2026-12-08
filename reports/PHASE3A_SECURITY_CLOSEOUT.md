# Phase 3A.1 — Security closeout

**Status:** Complete (local). Migration SQL prepared; **not executed**.  
**Deployment:** No push / no Vercel deploy. Production unchanged.

## Completed

### Authentication and authorization
- Verified company membership via `hasVerifiedCompanyMembership` (`user_roles` + company slug + pin match), not ID string equality alone.
- Permission matrix for marketing vs approver in `lib/auth/permissions.ts` (publication authorize/schedule/publish = approver only).
- Privileged post/company mutations go through `requirePostMutationAccess` / `requireAppSession`.
- Cross-company post access returns 403 after membership checks.

### Webhook security
- Zernio HMAC verification via `X-Zernio-Signature` in `lib/zernio/webhook-verify.ts`.
- Unverified requests must not mutate publishing records when secret is configured.
- Production config: set `ZERNIO_WEBHOOK_SECRET` to the value from Zernio dashboard.

### Explicit publishing authorization
- Creative approval (Gate 2) is separate from publication authorization.
- Durable fields prepared: `publish_authorized_at`, `publish_authorized_by`, `publication_authorization_status`.
- Transitional fallback still accepts legacy `scheduled_at` until migration is applied.
- Route: `POST /api/posts/[id]/authorize-publish`.

### Duplicate generation protection
- Claim / ambiguous / submitted / rejected outcomes in `lib/agents/generation-claim.ts`.
- Ambiguous outcomes are not auto-released for paid re-submission.
- Provider operation ids preserved; explicit retry required after ambiguous tokens.

## Files (primary)
- `lib/auth/permissions.ts`, `lib/api/require-post-access.ts`
- `lib/agents/publish-authorization.ts`, `lib/agents/generation-claim.ts`
- `lib/zernio/webhook-verify.ts`, `app/api/webhook/route.ts`
- `app/api/posts/[id]/authorize-publish/route.ts`
- `supabase/migrations/20261208120000_phase3a_publish_authorization_optional.sql`
- `supabase/migrations/20261208150000_phase3_consolidated.sql`

## Migrations (manual)
Apply consolidated Phase 3 SQL after review. Do not re-run previously applied migrations. Backfill only marks already-published rows.

## Limitations
- Until migration is applied, publish auth falls back to `scheduled_at`.
- Browser RLS remains defense-in-depth; privileged writes use service role with server-side checks.
- API costs: none for this closeout (no paid generation).

## Rollback
Local git checkpoint recommended after acceptance of this workstream.
