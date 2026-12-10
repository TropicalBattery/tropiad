import { readFileSync } from "fs";
import { resolve } from "path";
import { PGlite } from "@electric-sql/pglite";
import { describe, expect, it } from "vitest";

const MIGRATION_SQL = readFileSync(
  resolve(
    process.cwd(),
    "supabase/migrations/20261209120000_overstock_promotions_integration_closeout.sql"
  ),
  "utf8"
);

const COMP_A = "46b83ebf-dd3e-495a-a0ef-aed3d0155e0c";
const COMP_B = "11111111-1111-4111-8111-111111111111";

const BASELINE_SCHEMA_SQL = `
  do $$
  begin
    if not exists (select 1 from pg_roles where rolname = 'anon') then
      create role anon nologin;
    end if;
    if not exists (select 1 from pg_roles where rolname = 'authenticated') then
      create role authenticated nologin;
    end if;
    if not exists (select 1 from pg_roles where rolname = 'service_role') then
      create role service_role nologin;
    end if;
  end $$;

  create schema if not exists ads;

  create table ads.companies (
    id uuid primary key,
    slug text not null unique,
    name text not null
  );

  create table ads.content_runs (
    id uuid primary key default gen_random_uuid(),
    company_id uuid not null references ads.companies(id) on delete cascade,
    week_start date not null,
    status text not null default 'pending',
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now(),
    unique (company_id, week_start)
  );

  create table ads.product_photos (
    id uuid primary key default gen_random_uuid(),
    company_id uuid not null references ads.companies(id) on delete cascade,
    name text not null,
    sku text,
    active boolean not null default true
  );

  create table ads.promotions (
    id uuid primary key default gen_random_uuid(),
    company_id uuid not null references ads.companies(id) on delete cascade,
    title text not null,
    description text,
    start_date date not null,
    end_date date not null,
    status text not null default 'active',
    created_at timestamptz not null default now()
  );

  create table ads.overstock_selections (
    id uuid primary key default gen_random_uuid(),
    company_id uuid not null references ads.companies(id) on delete cascade,
    skus text[] not null,
    post_count integer not null default 1 check (post_count > 0),
    status text not null default 'queued',
    source_type text not null default 'manual_queue',
    source_recommendation_id uuid references ads.overstock_selections(id) on delete set null,
    opportunity_score numeric,
    consumed_by_run_id uuid references ads.content_runs(id) on delete set null,
    consumed_at timestamptz,
    created_at timestamptz not null default now()
  );

  create table ads.posts (
    id uuid primary key default gen_random_uuid(),
    company_id uuid not null references ads.companies(id) on delete cascade,
    run_id uuid references ads.content_runs(id) on delete cascade,
    platform text not null,
    content_type text not null,
    content_category text not null,
    concept text not null,
    featured_product_id uuid references ads.product_photos(id) on delete set null,
    voice_over_script text,
    suggested_time_tag text,
    gate1_status text not null default 'pending',
    gate2_status text not null default 'pending',
    pipeline_stage text not null default 'ideation',
    hashtags text[] not null default '{}'::text[],
    overstock_recommendation_id uuid references ads.overstock_selections(id) on delete set null,
    creative_brief jsonb,
    production_mode text,
    creative_style text,
    aspect_ratio text,
    created_at timestamptz not null default now()
  );

  insert into ads.companies (id, slug, name) values
    ('${COMP_A}', 'tropical-battery', 'Tropical Battery'),
    ('${COMP_B}', 'other-company', 'Other Company');
`;

async function createMigratedDb(): Promise<PGlite> {
  const db = new PGlite();
  await db.exec(BASELINE_SCHEMA_SQL);
  // Apply migration TWICE to verify full idempotency
  await db.exec(MIGRATION_SQL);
  await db.exec(MIGRATION_SQL);
  return db;
}

function makeConceptJson(overrides: {
  overstock_selection_id?: string | null;
  overstock_sku?: string | null;
  overstock_slot_index?: number | null;
  concept?: string;
}) {
  return {
    platform: "instagram",
    content_type: "image",
    content_category: "promotional",
    concept: overrides.concept ?? "Authentic overstock battery spotlight",
    featured_product_id: null,
    voice_over_script: null,
    suggested_time_tag: "morning",
    gate1_status: "pending",
    gate2_status: "pending",
    pipeline_stage: "ideation",
    hashtags: ["TropicalBattery"],
    overstock_recommendation_id: null,
    overstock_selection_id: overrides.overstock_selection_id ?? null,
    overstock_sku: overrides.overstock_sku ?? null,
    overstock_slot_index: overrides.overstock_slot_index ?? null,
    overstock_inventory_snapshot: null,
    overstock_strategy: null,
    promotion_id: null,
    advertised_price: null,
    creative_brief: null,
    production_mode: "protected_product",
    creative_style: "product_spotlight",
    aspect_ratio: "4:5",
  };
}

describe("Isolated PostgreSQL Migration Verification (3 Final Reliability Closures + Hardened RPCs)", () => {
  it("Gap 1: enforces claim_token ownership atomically at DB-level concept persistence and blocks stale workers", { timeout: 30_000 }, async () => {
    const db = await createMigratedDb();
    try {
      const runA = (
        await db.query<{ id: string }>(
          `insert into ads.content_runs (company_id, week_start) values ($1, '2026-12-07') returning id`,
          [COMP_A]
        )
      ).rows[0].id;
      const runB = (
        await db.query<{ id: string }>(
          `insert into ads.content_runs (company_id, week_start) values ($1, '2026-12-14') returning id`,
          [COMP_A]
        )
      ).rows[0].id;

      const selId = (
        await db.query<{ id: string }>(
          `insert into ads.overstock_selections (company_id, skus, post_count, status, source_type, is_uat)
           values ($1, array['96MP810L'], 1, 'queued', 'manual_queue', false) returning id`,
          [COMP_A]
        )
      ).rows[0].id;

      // Worker A claims selection S -> receives tokenA
      const claimA = (
        await db.query<{ id: string; claim_token: string }>(
          `select id, claim_token from ads.claim_overstock_selections($1, $2, 3, false, 7, 30, null)`,
          [COMP_A, runA]
        )
      ).rows[0];
      expect(claimA.id).toBe(selId);
      const tokenA = claimA.claim_token;

      // Simulate Worker A stalling (>30m) and Worker B reclaiming the selection -> tokenB
      await db.query(
        `update ads.overstock_selections set claimed_at = now() - interval '45 minutes' where id = $1`,
        [selId]
      );
      const claimB = (
        await db.query<{ id: string; claim_token: string }>(
          `select id, claim_token from ads.claim_overstock_selections($1, $2, 3, false, 7, 30, null)`,
          [COMP_A, runB]
        )
      ).rows[0];
      expect(claimB.id).toBe(selId);
      const tokenB = claimB.claim_token;
      expect(tokenB).not.toBe(tokenA);

      // 1a) Stale Worker A tries atomic persist RPC with old tokenA -> MUST FAIL & roll back
      const stalePayload = JSON.stringify([
        makeConceptJson({ concept: "Regular post from stale worker" }),
        makeConceptJson({
          overstock_selection_id: selId,
          overstock_sku: "96MP810L",
          overstock_slot_index: 0,
        }),
      ]);
      await expect(
        db.query(
          `select * from ads.persist_run_concepts_and_consume_overstock($1, $2, $3, $4::jsonb)`,
          [COMP_A, runA, tokenA, stalePayload]
        )
      ).rejects.toThrow(/Stale or invalid claim_token/i);

      // Verify ZERO posts were written (atomic rollback even for the regular post in the batch)
      const afterStaleRpc = (
        await db.query<{ cnt: string }>(`select count(*) as cnt from ads.posts`)
      ).rows[0].cnt;
      expect(Number(afterStaleRpc)).toBe(0);

      // 1b) Stale Worker A tries direct raw INSERT bypassing RPC -> DB trigger MUST REJECT
      await expect(
        db.query(
          `insert into ads.posts (company_id, run_id, platform, content_type, content_category, concept, overstock_selection_id, overstock_sku, overstock_slot_index)
           values ($1, $2, 'instagram', 'image', 'promotional', 'Direct stale insert', $3, '96MP810L', 0)`,
          [COMP_A, runA, selId]
        )
      ).rejects.toThrow(/without active matching claim_token/i);

      // 1c) Stale Worker A late release cannot clobber Worker B's claim
      const releasedByStale = (
        await db.query<{ n: number }>(
          `select ads.release_overstock_claims($1, $2, $3) as n`,
          [COMP_A, runA, tokenA]
        )
      ).rows[0].n;
      expect(releasedByStale).toBe(0);

      // 1d) Active Worker B persists & consumes atomically with tokenB -> SUCCEEDS
      const validPayload = JSON.stringify([
        makeConceptJson({
          overstock_selection_id: selId,
          overstock_sku: "96MP810L",
          overstock_slot_index: 0,
        }),
      ]);
      const resB = (
        await db.query<{
          inserted_post_count: number;
          selection_id: string;
          final_status: string;
          total_consumed_posts: number;
        }>(
          `select * from ads.persist_run_concepts_and_consume_overstock($1, $2, $3, $4::jsonb)`,
          [COMP_A, runB, tokenB, validPayload]
        )
      ).rows[0];
      expect(resB.inserted_post_count).toBe(1);
      expect(resB.selection_id).toBe(selId);
      expect(resB.final_status).toBe("consumed");
      expect(resB.total_consumed_posts).toBe(1);
    } finally {
      await db.close();
    }
  });

  it("Gap 2: reconciles already-persisted concepts during abandoned claim recovery before releasing or reallocating", { timeout: 30_000 }, async () => {
    const db = await createMigratedDb();
    try {
      const runA = (
        await db.query<{ id: string }>(
          `insert into ads.content_runs (company_id, week_start) values ($1, '2026-12-07') returning id`,
          [COMP_A]
        )
      ).rows[0].id;
      const runB = (
        await db.query<{ id: string }>(
          `insert into ads.content_runs (company_id, week_start) values ($1, '2026-12-14') returning id`,
          [COMP_A]
        )
      ).rows[0].id;

      // S1: post_count = 1 (will have 1 post persisted before crash prior to consumption)
      const selFull = (
        await db.query<{ id: string }>(
          `insert into ads.overstock_selections (company_id, skus, post_count, status, source_type, is_uat, priority)
           values ($1, array['SKU-FULL'], 1, 'queued', 'manual_queue', false, 10) returning id`,
          [COMP_A]
        )
      ).rows[0].id;

      // S2: post_count = 2 (will have only 1 of 2 posts persisted before crash prior to consumption)
      const selPartial = (
        await db.query<{ id: string }>(
          `insert into ads.overstock_selections (company_id, skus, post_count, status, source_type, is_uat, priority)
           values ($1, array['SKU-PARTIAL'], 2, 'queued', 'manual_queue', false, 20) returning id`,
          [COMP_A]
        )
      ).rows[0].id;

      const claimsA = (
        await db.query<{ id: string; claim_token: string }>(
          `select id, claim_token from ads.claim_overstock_selections($1, $2, 3, false, 7, 30, null)`,
          [COMP_A, runA]
        )
      ).rows;
      expect(claimsA).toHaveLength(2);
      const tokenA = claimsA[0].claim_token;

      // Simulate interruption AFTER DB post persistence (with valid claim token) BEFORE consumption:
      await db.exec("begin");
      await db.query(
        `select pg_catalog.set_config('ads.current_overstock_claim_token', $1, true)`,
        [tokenA]
      );
      await db.query(
        `insert into ads.posts (company_id, run_id, platform, content_type, content_category, concept, overstock_selection_id, overstock_sku, overstock_slot_index)
         values
           ($1, $2, 'instagram', 'image', 'promotional', 'Persisted before crash S1', $3, 'SKU-FULL', 0),
           ($1, $2, 'instagram', 'image', 'promotional', 'Persisted 1 of 2 before crash S2', $4, 'SKU-PARTIAL', 0)`,
        [COMP_A, runA, selFull, selPartial]
      );
      await db.exec("commit");

      // Both selections are still stuck in status='claiming' because worker crashed before consume!
      await db.query(
        `update ads.overstock_selections set claimed_at = now() - interval '45 minutes' where id = any($1::uuid[])`,
        [[selFull, selPartial]]
      );

      // Run B triggers abandoned claim recovery via claim_overstock_selections
      const claimsB = (
        await db.query<{
          id: string;
          claimed_skus: string[];
          claimed_post_count: number;
          consumed_post_count: number;
        }>(
          `select id, claimed_skus, claimed_post_count, consumed_post_count
           from ads.claim_overstock_selections($1, $2, 3, false, 7, 30, null)`,
          [COMP_A, runB]
        )
      ).rows;

      // S1 must NOT be reallocated — it must have been reconciled directly to 'consumed'
      const selFullRow = (
        await db.query<{
          status: string;
          consumed_post_count: number;
          consumed_by_run_id: string | null;
        }>(
          `select status, consumed_post_count, consumed_by_run_id from ads.overstock_selections where id = $1`,
          [selFull]
        )
      ).rows[0];
      expect(selFullRow.status).toBe("consumed");
      expect(selFullRow.consumed_post_count).toBe(1);
      expect(selFullRow.consumed_by_run_id).toBe(runA);

      // S2 must be reallocated ONLY for its remaining 1 post (NOT 2!)
      expect(claimsB).toHaveLength(1);
      expect(claimsB[0].id).toBe(selPartial);
      expect(claimsB[0].consumed_post_count).toBe(1);
      expect(claimsB[0].claimed_post_count).toBe(1);
      expect(claimsB[0].claimed_skus).toEqual(["SKU-PARTIAL"]);
    } finally {
      await db.close();
    }
  });

  it("Gap 3: fulfills single-SKU multi-post selections across campaigns and enforces cumulative campaign cap on repeated claims", { timeout: 30_000 }, async () => {
    const db = await createMigratedDb();
    try {
      const run1 = (
        await db.query<{ id: string }>(
          `insert into ads.content_runs (company_id, week_start) values ($1, '2026-12-07') returning id`,
          [COMP_A]
        )
      ).rows[0].id;
      const run2 = (
        await db.query<{ id: string }>(
          `insert into ads.content_runs (company_id, week_start) values ($1, '2026-12-14') returning id`,
          [COMP_A]
        )
      ).rows[0].id;
      const runCap = (
        await db.query<{ id: string }>(
          `insert into ads.content_runs (company_id, week_start) values ($1, '2026-12-21') returning id`,
          [COMP_A]
        )
      ).rows[0].id;

      // 3A) Single SKU requesting 3 posts across campaigns (post_count = 3, skus = ['96M918L'])
      const selSingleMulti = (
        await db.query<{ id: string }>(
          `insert into ads.overstock_selections (company_id, skus, post_count, status, source_type, is_uat, priority)
           values ($1, array['96M918L'], 3, 'queued', 'manual_queue', false, 10) returning id`,
          [COMP_A]
        )
      ).rows[0].id;

      // Campaign 1 has max_posts = 1 -> allocates 1 of 3
      const c1 = (
        await db.query<{ id: string; claim_token: string; claimed_post_count: number; claimed_skus: string[] }>(
          `select id, claim_token, claimed_post_count, claimed_skus
           from ads.claim_overstock_selections($1, $2, 1, false, 7, 30, null)`,
          [COMP_A, run1]
        )
      ).rows[0];
      expect(c1.claimed_post_count).toBe(1);
      expect(c1.claimed_skus).toEqual(["96M918L"]);

      const p1 = (
        await db.query<{ final_status: string; total_consumed_posts: number }>(
          `select final_status, total_consumed_posts
           from ads.persist_run_concepts_and_consume_overstock($1, $2, $3, $4::jsonb)`,
          [
            COMP_A,
            run1,
            c1.claim_token,
            JSON.stringify([
              makeConceptJson({
                overstock_selection_id: selSingleMulti,
                overstock_sku: "96M918L",
                overstock_slot_index: 0,
              }),
            ]),
          ]
        )
      ).rows[0];
      // Must return to 'queued' with 1/3 consumed (NOT prematurely consumed!)
      expect(p1.final_status).toBe("queued");
      expect(p1.total_consumed_posts).toBe(1);

      // Campaign 2 has max_posts = 3 -> MUST claim remaining 2 posts (NOT stuck queued!)
      const c2 = (
        await db.query<{ id: string; claim_token: string; claimed_post_count: number; claimed_skus: string[] }>(
          `select id, claim_token, claimed_post_count, claimed_skus
           from ads.claim_overstock_selections($1, $2, 3, false, 7, 30, null)`,
          [COMP_A, run2]
        )
      ).rows[0];
      expect(c2.id).toBe(selSingleMulti);
      expect(c2.claimed_post_count).toBe(2);
      expect(c2.claimed_skus).toEqual(["96M918L"]);

      const p2 = (
        await db.query<{ final_status: string; total_consumed_posts: number }>(
          `select final_status, total_consumed_posts
           from ads.persist_run_concepts_and_consume_overstock($1, $2, $3, $4::jsonb)`,
          [
            COMP_A,
            run2,
            c2.claim_token,
            JSON.stringify([
              makeConceptJson({
                overstock_selection_id: selSingleMulti,
                overstock_sku: "96M918L",
                overstock_slot_index: 0,
              }),
              makeConceptJson({
                overstock_selection_id: selSingleMulti,
                overstock_sku: "96M918L",
                overstock_slot_index: 1,
              }),
            ]),
          ]
        )
      ).rows[0];
      expect(p2.final_status).toBe("consumed");
      expect(p2.total_consumed_posts).toBe(3);

      // 3B) Cumulative campaign cap across repeated claims for the SAME runCap (max_posts = 3)
      await db.query(
        `insert into ads.overstock_selections (company_id, skus, post_count, status, source_type, is_uat, priority)
         values
           ($1, array['SKU-1'], 1, 'queued', 'manual_queue', false, 10),
           ($1, array['SKU-2'], 1, 'queued', 'manual_queue', false, 20),
           ($1, array['SKU-3'], 1, 'queued', 'manual_queue', false, 30),
           ($1, array['SKU-4'], 1, 'queued', 'manual_queue', false, 40)`,
        [COMP_A]
      );

      // First claim on runCap requests up to 2 posts
      const firstBatch = (
        await db.query<{ id: string; claimed_post_count: number }>(
          `select id, claimed_post_count from ads.claim_overstock_selections($1, $2, 2, false, 7, 30, null)`,
          [COMP_A, runCap]
        )
      ).rows;
      expect(firstBatch).toHaveLength(2);

      // Repeated claim on the SAME runCap with max_posts = 3 may claim AT MOST 1 more post
      const secondBatch = (
        await db.query<{ id: string; claimed_post_count: number }>(
          `select id, claimed_post_count from ads.claim_overstock_selections($1, $2, 3, false, 7, 30, null)`,
          [COMP_A, runCap]
        )
      ).rows;
      expect(secondBatch).toHaveLength(1);

      // Third claim on the SAME runCap with max_posts = 3 MUST return 0 rows
      const thirdBatch = (
        await db.query<{ id: string }>(
          `select id from ads.claim_overstock_selections($1, $2, 3, false, 7, 30, null)`,
          [COMP_A, runCap]
        )
      ).rows;
      expect(thirdBatch).toHaveLength(0);
    } finally {
      await db.close();
    }
  });

  it("enforces same-SKU concurrency, run/UAT scope, NULL expires_at, company triggers, UAT promo dates, and RPC grants", { timeout: 30_000 }, async () => {
    const db = await createMigratedDb();
    try {
      const prodRun = (
        await db.query<{ id: string }>(
          `insert into ads.content_runs (company_id, week_start) values ($1, '2026-12-07') returning id`,
          [COMP_A]
        )
      ).rows[0].id;
      const prodRun2 = (
        await db.query<{ id: string }>(
          `insert into ads.content_runs (company_id, week_start) values ($1, '2026-12-14') returning id`,
          [COMP_A]
        )
      ).rows[0].id;
      const uatRun = (
        await db.query<{ id: string }>(
          `insert into ads.content_runs (company_id, week_start) values ($1, '2099-12-13') returning id`,
          [COMP_A]
        )
      ).rows[0].id;

      // Two distinct queued rows with the same SKU + one expired NULL-expires_at row
      await db.query(
        `insert into ads.overstock_selections (company_id, skus, post_count, status, source_type, is_uat, created_at, expires_at)
         values
           ($1, array['SKU-RACE'], 1, 'queued', 'manual_queue', false, now() - interval '1 day', null),
           ($1, array['SKU-RACE'], 1, 'queued', 'manual_queue', false, now() - interval '12 hours', null),
           ($1, array['SKU-EXPIRED'], 1, 'queued', 'manual_queue', false, now() - interval '10 days', null)`,
        [COMP_A]
      );

      // Run 1 claims 1st SKU-RACE row; expired NULL-expires_at row is ignored
      const c1 = (
        await db.query<{ skus: string[] }>(
          `select skus from ads.claim_overstock_selections($1, $2, 3, false, 7, 30, null)`,
          [COMP_A, prodRun]
        )
      ).rows;
      expect(c1).toHaveLength(1);
      expect(c1[0].skus).toEqual(["SKU-RACE"]);

      // Concurrent Run 2 CANNOT claim the 2nd SKU-RACE row while Run 1 holds 'claiming'
      const c2 = (
        await db.query<{ skus: string[] }>(
          `select skus from ads.claim_overstock_selections($1, $2, 3, false, 7, 30, null)`,
          [COMP_A, prodRun2]
        )
      ).rows;
      expect(c2).toHaveLength(0);

      // Run scope mismatch (UAT run asking for production selections) MUST fail
      await expect(
        db.query(
          `select * from ads.claim_overstock_selections($1, $2, 3, false, 7, 30, null)`,
          [COMP_A, uatRun]
        )
      ).rejects.toThrow(/scope mismatch/i);

      // Wrong company MUST fail
      await expect(
        db.query(
          `select * from ads.claim_overstock_selections($1, $2, 3, false, 7, 30, null)`,
          [COMP_B, prodRun]
        )
      ).rejects.toThrow(/does not belong to company/i);

      // UAT promotion with current production dates MUST be rejected by promotions_uat_dates_check
      await expect(
        db.query(
          `insert into ads.promotions (company_id, title, start_date, end_date, is_uat)
           values ($1, 'Leaky UAT Promo', '2026-12-01', '2026-12-31', true)`,
          [COMP_A]
        )
      ).rejects.toThrow(/promotions_uat_dates_check/i);

      // Valid isolated UAT promotion (2099-12-07..2099-12-20) succeeds
      const promoCompB = (
        await db.query<{ id: string }>(
          `insert into ads.promotions (company_id, title, start_date, end_date, is_uat)
           values ($1, 'Company B Promo', '2099-12-07', '2099-12-20', true) returning id`,
          [COMP_B]
        )
      ).rows[0].id;

      // Cross-company promotion link MUST be rejected by company consistency trigger
      await expect(
        db.query(
          `insert into ads.overstock_selections (company_id, skus, post_count, status, source_type, is_uat, promotion_id)
           values ($1, array['96MP810L'], 1, 'queued', 'uat_queue', true, $2)`,
          [COMP_A, promoCompB]
        )
      ).rejects.toThrow(/belongs to a different company/i);

      // Hardened RPC permissions: anon & authenticated DENIED, service_role GRANTED
      const fns = [
        "ads.reconcile_abandoned_overstock_claims(uuid, boolean, integer)",
        "ads.claim_overstock_selections(uuid, uuid, integer, boolean, integer, integer, uuid)",
        "ads.consume_overstock_selections(uuid, uuid, uuid)",
        "ads.persist_run_concepts_and_consume_overstock(uuid, uuid, uuid, jsonb)",
        "ads.release_overstock_claims(uuid, uuid, uuid)",
      ];
      for (const fn of fns) {
        const priv = (
          await db.query<{
            anon_exec: boolean;
            auth_exec: boolean;
            svc_exec: boolean;
          }>(
            `select
               has_function_privilege('anon', $1, 'EXECUTE') as anon_exec,
               has_function_privilege('authenticated', $1, 'EXECUTE') as auth_exec,
               has_function_privilege('service_role', $1, 'EXECUTE') as svc_exec`,
            [fn]
          )
        ).rows[0];
        expect(priv.anon_exec).toBe(false);
        expect(priv.auth_exec).toBe(false);
        expect(priv.svc_exec).toBe(true);
      }
    } finally {
      await db.close();
    }
  });
});
