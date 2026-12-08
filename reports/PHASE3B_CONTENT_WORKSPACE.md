# Phase 3B — Content Workspace redesign

**Status:** Complete (local).  
**Route:** `/dashboard/tropical-battery/approve` retains compatibility and renders `ContentWorkspace`.

## Completed
- Media-focused Content Workspace with heading, New content action, status summary, search, type/status/week filters, list + grid views, detail drawer, archive access.
- Weekly cycles are optional filters, not the primary structure.
- Canonical UX statuses via `deriveContentUxStatus` shared by API, badges, and workspace counts.
- Default view: all active content across weeks; filters preserved on refresh; polling failures do not clear loaded content.
- UAT records excluded from production views.
- Approval actions keep creative approval separate from publication authorization.
- Soft archive via `archived_at` / `archived_by` (migration prepared).

## Primary files
- `components/workspace/*`
- `lib/content/status.ts`, `lib/content/workspace.ts`
- `app/api/...` workspace/archive routes
- `app/dashboard/.../approve` page

## Limitations
- Archive metadata requires consolidated migration for durability.
- Full Creative Studio not in scope.
- Screenshots captured during Phase 3F local UAT.

## Follow-up (post-[Report writer](8fc8805b-e03d-4a2c-84da-adde7e9fc230))
- Workspace API refresh now returns the SSR baseline (not status-prefiltered), so published/historical rows are no longer dropped when filters change or polling refreshes.

## Migrations
See `supabase/migrations/20261208150000_phase3_consolidated.sql` (archive columns).

## API costs
None.
