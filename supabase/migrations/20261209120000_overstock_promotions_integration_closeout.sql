-- =============================================================================
-- tropiAd — Overstock & Promotions Integration Closeout (Final Consolidated)
-- =============================================================================
-- MANUAL REVIEW ONLY — DO NOT EXECUTE AUTOMATICALLY.
--
-- Scope: `ads` schema ONLY. ZERO changes to `public` inventory tables, views,
-- materialized views, or ERP synchronization jobs.
--
-- Hardened guarantees (12 pre-UAT review corrections + 3 final reliability closures):
--   1. Explicit verified `overstock_selections_source_type_check` preserving
--      existing valid source types ('manual_queue', 'overstock_score') and
--      adding isolated UAT source types ('uat_queue', 'uat_overstock_score').
--   2. Run ownership & scope validation inside all claim/persist/consume/release
--      RPCs (company_id match + week_start >= '2099-01-01' UAT scope match).
--   3. Transaction-scoped advisory lock per (company_id, is_uat) + active
--      claiming-SKU & persisted-run-SKU scan so different rows sharing the same
--      SKU can NEVER be claimed concurrently.
--   4. Partial SKU overlap, single-SKU multi-post cross-campaign fulfillment,
--      and cumulative campaign cap enforcement across repeated claims for the
--      same run (`claimed_skus`, `claimed_post_count`, `consumed_skus`,
--      `consumed_post_count`).
--   5. Atomic DB-level claim-token enforcement at concept persistence via BOTH
--      single-transaction `ads.persist_run_concepts_and_consume_overstock(...)`
--      AND trigger-level verification on `ads.posts` (`ads.current_overstock_claim_token`)
--      so stale workers cannot persist concepts or consume selections after
--      losing their claim.
--   6. Abandoned claim recovery (`ads.reconcile_abandoned_overstock_claims`)
--      reconciles already-persisted concepts in `ads.posts` BEFORE releasing or
--      reallocating stale claims (transitioning fully persisted rows directly to
--      `consumed` and preserving partial `consumed_post_count` / `consumed_skus`).
--   7. Existing queued records with NULL `expires_at` evaluated using
--      `coalesce(expires_at, created_at + make_interval(days => p_validity_days))`.
--   8. Cross-table company ownership triggers on `ads.overstock_selections`
--      and `ads.posts`.
--   9. Hardened RPC grants: REVOKE ALL from PUBLIC, anon, authenticated;
--      GRANT EXECUTE only to service_role; restricted `search_path = pg_catalog, ads`.
--  10. Exact named constraint definitions — zero broad wildcard discovery.
--  11. UAT isolation for BOTH selections (`is_uat` + `source_type = 'uat_queue'`)
--      AND promotions (`is_uat` + `start_date >= '2099-01-01'`) so the currently
--      deployed production application can NEVER consume UAT selections or
--      incorporate UAT-only promotions. Existing 5 production queue rows intact.
--  12. Safe fail-closed validation support across all 7 workflow checkpoints.
-- =============================================================================

begin;

-- ---------------------------------------------------------------------------
-- 1) ads.overstock_selections — columns, exact named constraints, and indexes
-- ---------------------------------------------------------------------------

alter table ads.overstock_selections
  add column if not exists expires_at timestamptz,
  add column if not exists priority integer not null default 100,
  add column if not exists claimed_by_run_id uuid references ads.content_runs(id) on delete set null,
  add column if not exists claimed_at timestamptz,
  add column if not exists claim_token uuid,
  add column if not exists claimed_skus text[] not null default '{}'::text[],
  add column if not exists claimed_post_count integer not null default 0,
  add column if not exists consumed_skus text[] not null default '{}'::text[],
  add column if not exists consumed_post_count integer not null default 0,
  add column if not exists cooldown_override_reason text,
  add column if not exists cooldown_overridden_by text,
  add column if not exists disqualification_reason text,
  add column if not exists superseded_by_id uuid references ads.overstock_selections(id) on delete set null,
  add column if not exists promotion_id uuid references ads.promotions(id) on delete set null,
  add column if not exists is_uat boolean not null default false;

-- Exact verified constraints (never broad wildcard discovery)
alter table ads.overstock_selections
  drop constraint if exists overstock_selections_status_check;
alter table ads.overstock_selections
  add constraint overstock_selections_status_check
  check (
    status = any (
      array[
        'queued'::text,
        'claiming'::text,
        'consumed'::text,
        'cancelled'::text,
        'recommended'::text,
        'dismissed'::text,
        'approved'::text,
        'expired'::text,
        'superseded'::text,
        'disqualified'::text
      ]
    )
  );

alter table ads.overstock_selections
  drop constraint if exists overstock_selections_source_type_check;
alter table ads.overstock_selections
  add constraint overstock_selections_source_type_check
  check (
    source_type = any (
      array[
        'manual_queue'::text,
        'overstock_score'::text,
        'uat_queue'::text,
        'uat_overstock_score'::text
      ]
    )
  );

alter table ads.overstock_selections
  drop constraint if exists overstock_selections_uat_scope_check;
alter table ads.overstock_selections
  add constraint overstock_selections_uat_scope_check
  check (
    (is_uat = true and source_type = any (array['uat_queue'::text, 'uat_overstock_score'::text]))
    or (is_uat = false and source_type = any (array['manual_queue'::text, 'overstock_score'::text]))
  );

alter table ads.overstock_selections
  drop constraint if exists overstock_selections_consumed_post_count_check;
alter table ads.overstock_selections
  add constraint overstock_selections_consumed_post_count_check
  check (consumed_post_count >= 0 and consumed_post_count <= post_count);

alter table ads.overstock_selections
  drop constraint if exists overstock_selections_claimed_post_count_check;
alter table ads.overstock_selections
  add constraint overstock_selections_claimed_post_count_check
  check (claimed_post_count >= 0 and claimed_post_count <= post_count);

comment on column ads.overstock_selections.expires_at is
  'Optional explicit expiry deadline. When NULL, runtime & RPC evaluate created_at + configured validity days (default 7d).';
comment on column ads.overstock_selections.priority is
  'Operator selection priority (lower value = higher priority; default 100).';
comment on column ads.overstock_selections.claimed_by_run_id is
  'Run currently claiming this selection during ideation (status = claiming).';
comment on column ads.overstock_selections.claimed_at is
  'Timestamp when atomic claim lock was acquired; used to recover abandoned claims.';
comment on column ads.overstock_selections.claim_token is
  'Opaque fencing token issued by ads.claim_overstock_selections; atomically verified at DB persistence, release, and consumption.';
comment on column ads.overstock_selections.claimed_skus is
  'Exact subset of SKUs allocated to the current claiming run.';
comment on column ads.overstock_selections.claimed_post_count is
  'Exact number of posts allocated to the current claiming run (<= remaining unconsumed posts).';
comment on column ads.overstock_selections.consumed_skus is
  'SKUs from this selection whose concepts have been durably persisted in ads.posts.';
comment on column ads.overstock_selections.consumed_post_count is
  'Number of posts from this selection durably persisted in ads.posts. Status transitions to consumed only when consumed_post_count >= post_count.';
comment on column ads.overstock_selections.cooldown_override_reason is
  'Business justification recorded when an authorized operator overrides the 14-day repeat SKU cooldown.';
comment on column ads.overstock_selections.cooldown_overridden_by is
  'Email of the authorized operator who approved a cooldown override.';
comment on column ads.overstock_selections.disqualification_reason is
  'Reason a queued or recommended selection was disqualified (e.g. sold out, stale inventory, manual reconciliation).';
comment on column ads.overstock_selections.superseded_by_id is
  'Optional pointer to the newer selection that superseded a duplicate queued selection during reconciliation.';
comment on column ads.overstock_selections.promotion_id is
  'Optional approved promotion coordinated with this overstock selection.';
comment on column ads.overstock_selections.is_uat is
  'True for isolated controlled UAT selections. Constrained with source_type in (uat_queue, uat_overstock_score) so deployed production workers ignore UAT rows.';

create index if not exists idx_overstock_selections_queue_order
  on ads.overstock_selections (company_id, is_uat, status, priority asc, created_at asc)
  where status in ('queued', 'claiming');

create index if not exists idx_overstock_selections_skus_gin
  on ads.overstock_selections using gin (skus);

create index if not exists idx_overstock_selections_claimed_run_token
  on ads.overstock_selections (claimed_by_run_id, claim_token)
  where claimed_by_run_id is not null;

create index if not exists idx_overstock_selections_expires_at
  on ads.overstock_selections (company_id, expires_at)
  where expires_at is not null;

-- ---------------------------------------------------------------------------
-- 2) ads.promotions — product SKU linkage, approval governance & UAT isolation
-- ---------------------------------------------------------------------------

alter table ads.promotions
  add column if not exists scope text not null default 'general',
  add column if not exists target_skus text[] not null default '{}'::text[],
  add column if not exists approved_copy text,
  add column if not exists approved_selling_price numeric,
  add column if not exists currency text not null default 'JMD',
  add column if not exists conditions text,
  add column if not exists approval_status text not null default 'draft',
  add column if not exists approved_at timestamptz,
  add column if not exists approved_by_email text,
  add column if not exists is_uat boolean not null default false,
  add column if not exists updated_at timestamptz not null default now();

alter table ads.promotions
  drop constraint if exists promotions_scope_check;
alter table ads.promotions
  add constraint promotions_scope_check
  check (scope in ('general', 'product'));

alter table ads.promotions
  drop constraint if exists promotions_approval_status_check;
alter table ads.promotions
  add constraint promotions_approval_status_check
  check (approval_status in ('draft', 'approved', 'paused', 'expired'));

alter table ads.promotions
  drop constraint if exists promotions_approved_selling_price_check;
alter table ads.promotions
  add constraint promotions_approved_selling_price_check
  check (approved_selling_price is null or approved_selling_price > 0);

-- Guarantees UAT-only test promotions ALWAYS sit in the isolated 2099+ date window
-- so the currently deployed production app (which filters start_date <= weekStart <= end_date)
-- can NEVER incorporate a UAT-only promotion into production campaigns.
alter table ads.promotions
  drop constraint if exists promotions_uat_dates_check;
alter table ads.promotions
  add constraint promotions_uat_dates_check
  check (not is_uat or start_date >= date '2099-01-01');

comment on column ads.promotions.scope is
  'general = brand-wide offer; product = SKU-specific offer tied to target_skus.';
comment on column ads.promotions.target_skus is
  'Exact inventory SKUs applicable to product-specific promotions.';
comment on column ads.promotions.approved_copy is
  'Business-approved promotional phrasing; AI must not invent discounts or claims outside this.';
comment on column ads.promotions.approved_selling_price is
  'Authoritative approved customer-facing selling price (never landed cost).';
comment on column ads.promotions.conditions is
  'Required promotional terms/conditions (e.g. while stocks last, branch eligibility).';
comment on column ads.promotions.approval_status is
  'draft | approved | paused | expired. Only approved promotions may be coordinated into campaigns.';
comment on column ads.promotions.is_uat is
  'True for isolated UAT test promotions (constrained to start_date >= 2099-01-01 so deployed production code never selects them).';

create index if not exists idx_promotions_target_skus_gin
  on ads.promotions using gin (target_skus);

create index if not exists idx_promotions_company_approval_dates
  on ads.promotions (company_id, is_uat, approval_status, start_date, end_date);

alter table ads.promotions enable row level security;

do $$
begin
  if not exists (
    select 1 from pg_catalog.pg_policies
    where schemaname = 'ads'
      and tablename = 'promotions'
      and policyname = 'promotions_service_role_all'
  ) then
    create policy promotions_service_role_all
      on ads.promotions
      for all
      to service_role
      using (true)
      with check (true);
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- 3) ads.posts — durable traceability, idempotency slot & offer validation
-- ---------------------------------------------------------------------------

alter table ads.posts
  add column if not exists overstock_selection_id uuid references ads.overstock_selections(id) on delete set null,
  add column if not exists overstock_sku text,
  add column if not exists overstock_slot_index integer,
  add column if not exists overstock_inventory_snapshot jsonb,
  add column if not exists overstock_strategy jsonb,
  add column if not exists promotion_id uuid references ads.promotions(id) on delete set null,
  add column if not exists advertised_price numeric,
  add column if not exists offer_validation_status text,
  add column if not exists offer_validation_reason text,
  add column if not exists offer_validated_at timestamptz;

alter table ads.posts
  drop constraint if exists posts_offer_validation_status_check;
alter table ads.posts
  add constraint posts_offer_validation_status_check
  check (
    offer_validation_status is null
    or offer_validation_status in ('valid', 'warning', 'held')
  );

alter table ads.posts
  drop constraint if exists posts_overstock_slot_index_check;
alter table ads.posts
  add constraint posts_overstock_slot_index_check
  check (overstock_slot_index is null or overstock_slot_index >= 0);

comment on column ads.posts.overstock_selection_id is
  'Approved/queued ads.overstock_selections row that generated this concept.';
comment on column ads.posts.overstock_sku is
  'Authoritative inventory SKU featured by this overstock/product post.';
comment on column ads.posts.overstock_slot_index is
  '0-based slot index within a run for idempotent concept persistence across interrupted retries.';
comment on column ads.posts.overstock_inventory_snapshot is
  'Point-in-time inventory baseline snapshot copied at concept creation for performance reporting.';
comment on column ads.posts.overstock_strategy is
  'Marketing strategy snapshot (campaign_angle, target_audience, customer_problem, narrative).';
comment on column ads.posts.promotion_id is
  'Coordinated approved promotion linked to this post, when applicable.';
comment on column ads.posts.advertised_price is
  'Verified customer-facing selling price featured in this post, if any (never landed cost).';
comment on column ads.posts.offer_validation_status is
  'valid | warning | held — result of stock/freshness/price/promotion checkpoint validation.';
comment on column ads.posts.offer_validation_reason is
  'Human-readable explanation when a post is placed on hold or carries an inventory/offer warning.';
comment on column ads.posts.offer_validated_at is
  'Timestamp of the most recent inventory & pricing revalidation check.';

create index if not exists idx_posts_company_overstock_sku
  on ads.posts (company_id, overstock_sku)
  where overstock_sku is not null;

create index if not exists idx_posts_company_overstock_selection
  on ads.posts (overstock_selection_id)
  where overstock_selection_id is not null;

create unique index if not exists idx_posts_run_overstock_slot_unique
  on ads.posts (run_id, overstock_selection_id, overstock_slot_index)
  where run_id is not null
    and overstock_selection_id is not null
    and overstock_slot_index is not null;

create index if not exists idx_posts_company_promotion
  on ads.posts (company_id, promotion_id)
  where promotion_id is not null;

create index if not exists idx_posts_company_offer_validation
  on ads.posts (company_id, offer_validation_status)
  where offer_validation_status in ('warning', 'held');

-- ---------------------------------------------------------------------------
-- 4) Cross-table company ownership & DB-level claim-token enforcement triggers
-- ---------------------------------------------------------------------------

create or replace function ads.enforce_overstock_selection_company_consistency()
returns trigger
language plpgsql
set search_path = pg_catalog, ads
as $$
declare
  v_ref_company uuid;
begin
  if new.source_recommendation_id is not null then
    select company_id into v_ref_company
    from ads.overstock_selections
    where id = new.source_recommendation_id;
    if v_ref_company is distinct from new.company_id then
      raise exception 'overstock_selections.source_recommendation_id (%) belongs to a different company', new.source_recommendation_id;
    end if;
  end if;

  if new.superseded_by_id is not null then
    select company_id into v_ref_company
    from ads.overstock_selections
    where id = new.superseded_by_id;
    if v_ref_company is distinct from new.company_id then
      raise exception 'overstock_selections.superseded_by_id (%) belongs to a different company', new.superseded_by_id;
    end if;
  end if;

  if new.promotion_id is not null then
    select company_id into v_ref_company
    from ads.promotions
    where id = new.promotion_id;
    if v_ref_company is distinct from new.company_id then
      raise exception 'overstock_selections.promotion_id (%) belongs to a different company', new.promotion_id;
    end if;
  end if;

  if new.claimed_by_run_id is not null then
    select company_id into v_ref_company
    from ads.content_runs
    where id = new.claimed_by_run_id;
    if v_ref_company is distinct from new.company_id then
      raise exception 'overstock_selections.claimed_by_run_id (%) belongs to a different company', new.claimed_by_run_id;
    end if;
  end if;

  if new.consumed_by_run_id is not null then
    select company_id into v_ref_company
    from ads.content_runs
    where id = new.consumed_by_run_id;
    if v_ref_company is distinct from new.company_id then
      raise exception 'overstock_selections.consumed_by_run_id (%) belongs to a different company', new.consumed_by_run_id;
    end if;
  end if;

  return new;
end;
$$;

drop trigger if exists trg_overstock_selection_company_consistency on ads.overstock_selections;
create trigger trg_overstock_selection_company_consistency
  before insert or update on ads.overstock_selections
  for each row
  execute function ads.enforce_overstock_selection_company_consistency();

create or replace function ads.enforce_post_overstock_company_consistency()
returns trigger
language plpgsql
set search_path = pg_catalog, ads
as $$
declare
  v_ref_company uuid;
  v_sel ads.overstock_selections%rowtype;
  v_expected_token text;
begin
  if new.run_id is not null then
    select company_id into v_ref_company
    from ads.content_runs
    where id = new.run_id;
    if v_ref_company is distinct from new.company_id then
      raise exception 'posts.run_id (%) belongs to a different company', new.run_id;
    end if;
  end if;

  if new.overstock_recommendation_id is not null then
    select company_id into v_ref_company
    from ads.overstock_selections
    where id = new.overstock_recommendation_id;
    if v_ref_company is distinct from new.company_id then
      raise exception 'posts.overstock_recommendation_id (%) belongs to a different company', new.overstock_recommendation_id;
    end if;
  end if;

  if new.overstock_selection_id is not null then
    select * into v_sel
    from ads.overstock_selections
    where id = new.overstock_selection_id
    for share;

    if v_sel.id is null or v_sel.company_id is distinct from new.company_id then
      raise exception 'posts.overstock_selection_id (%) belongs to a different company', new.overstock_selection_id;
    end if;

    -- Atomic DB-level claim-token enforcement on INSERT or reassignment of overstock_selection_id:
    -- prevents stale workers from writing overstock concepts after losing their claim token.
    if tg_op = 'INSERT' or (tg_op = 'UPDATE' and new.overstock_selection_id is distinct from old.overstock_selection_id) then
      v_expected_token := nullif(pg_catalog.current_setting('ads.current_overstock_claim_token', true), '');
      if new.run_id is null
         or v_sel.status <> 'claiming'
         or v_sel.claimed_by_run_id is distinct from new.run_id
         or v_sel.claim_token is null
         or v_expected_token is null
         or v_sel.claim_token::text <> v_expected_token then
        raise exception 'Cannot persist post for overstock selection % without active matching claim_token for run %',
          new.overstock_selection_id, new.run_id;
      end if;
    end if;
  end if;

  if new.promotion_id is not null then
    select company_id into v_ref_company
    from ads.promotions
    where id = new.promotion_id;
    if v_ref_company is distinct from new.company_id then
      raise exception 'posts.promotion_id (%) belongs to a different company', new.promotion_id;
    end if;
  end if;

  if new.featured_product_id is not null then
    select company_id into v_ref_company
    from ads.product_photos
    where id = new.featured_product_id;
    if v_ref_company is distinct from new.company_id then
      raise exception 'posts.featured_product_id (%) belongs to a different company', new.featured_product_id;
    end if;
  end if;

  return new;
end;
$$;

drop trigger if exists trg_post_overstock_company_consistency on ads.posts;
create trigger trg_post_overstock_company_consistency
  before insert or update on ads.posts
  for each row
  execute function ads.enforce_post_overstock_company_consistency();

-- ---------------------------------------------------------------------------
-- 5) Hardened atomic RPCs:
--    - ads.reconcile_abandoned_overstock_claims
--    - ads.claim_overstock_selections
--    - ads.consume_overstock_selections
--    - ads.persist_run_concepts_and_consume_overstock
--    - ads.release_overstock_claims
-- ---------------------------------------------------------------------------

-- Remove prior unhardened overloads if present from earlier draft review
drop function if exists ads.claim_overstock_selections(uuid, uuid, integer, boolean, integer);
drop function if exists ads.release_overstock_claims(uuid);

-- Reconciles already-persisted ads.posts BEFORE releasing or reallocating abandoned claims.
create or replace function ads.reconcile_abandoned_overstock_claims(
  p_company_id uuid,
  p_include_uat boolean default false,
  p_stale_claim_minutes integer default 30
)
returns table (
  selection_id uuid,
  reconciled_status text,
  persisted_posts integer,
  total_consumed_posts integer
)
language plpgsql
security definer
set search_path = pg_catalog, ads
as $$
declare
  v_stale ads.overstock_selections%rowtype;
  v_total_persisted_count integer;
  v_total_persisted_skus text[];
  v_last_run_id uuid;
  v_new_consumed_posts integer;
  v_new_consumed_skus text[];
  v_sku text;
  v_next_status text;
begin
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('ads.overstock_queue:' || p_company_id::text || ':' || p_include_uat::text, 0)
  );

  for v_stale in
    select *
    from ads.overstock_selections
    where company_id = p_company_id
      and is_uat = p_include_uat
      and status = 'claiming'
      and claimed_at < pg_catalog.now() - pg_catalog.make_interval(mins => greatest(1, coalesce(p_stale_claim_minutes, 30)))
    for update
  loop
    select
      pg_catalog.count(*)::integer,
      coalesce(
        pg_catalog.array_agg(distinct pg_catalog.upper(pg_catalog.btrim(p.overstock_sku)))
          filter (where p.overstock_sku is not null and pg_catalog.btrim(p.overstock_sku) <> ''),
        '{}'::text[]
      ),
      (
        select p2.run_id
        from ads.posts p2
        where p2.company_id = p_company_id
          and p2.overstock_selection_id = v_stale.id
          and p2.run_id is not null
        order by p2.created_at desc
        limit 1
      )
    into v_total_persisted_count, v_total_persisted_skus, v_last_run_id
    from ads.posts p
    where p.company_id = p_company_id
      and p.overstock_selection_id = v_stale.id;

    v_new_consumed_skus := coalesce(v_stale.consumed_skus, '{}'::text[]);
    foreach v_sku in array v_total_persisted_skus loop
      if not (v_sku = any(v_new_consumed_skus)) then
        v_new_consumed_skus := pg_catalog.array_append(v_new_consumed_skus, v_sku);
      end if;
    end loop;

    v_new_consumed_posts := least(
      v_stale.post_count,
      greatest(v_stale.consumed_post_count, v_total_persisted_count)
    );

    if v_new_consumed_posts >= v_stale.post_count then
      v_next_status := 'consumed';
    else
      v_next_status := 'queued';
    end if;

    update ads.overstock_selections
    set status = v_next_status,
        consumed_post_count = v_new_consumed_posts,
        consumed_skus = v_new_consumed_skus,
        consumed_by_run_id = case
          when v_next_status = 'consumed' then coalesce(v_last_run_id, v_stale.claimed_by_run_id, consumed_by_run_id)
          else consumed_by_run_id
        end,
        consumed_at = case
          when v_next_status = 'consumed' then coalesce(consumed_at, pg_catalog.now())
          else consumed_at
        end,
        claimed_by_run_id = null,
        claimed_at = null,
        claim_token = null,
        claimed_skus = '{}'::text[],
        claimed_post_count = 0
    where id = v_stale.id;

    if v_next_status = 'consumed' and v_stale.source_recommendation_id is not null then
      update ads.overstock_selections
      set consumed_by_run_id = coalesce(v_last_run_id, v_stale.claimed_by_run_id, consumed_by_run_id),
          consumed_at = coalesce(consumed_at, pg_catalog.now())
      where id = v_stale.source_recommendation_id
        and company_id = p_company_id
        and source_type in ('overstock_score', 'uat_overstock_score');
    end if;

    selection_id := v_stale.id;
    reconciled_status := v_next_status;
    persisted_posts := v_total_persisted_count;
    total_consumed_posts := v_new_consumed_posts;
    return next;
  end loop;
end;
$$;

create or replace function ads.claim_overstock_selections(
  p_company_id uuid,
  p_run_id uuid,
  p_max_posts integer default 3,
  p_include_uat boolean default false,
  p_validity_days integer default 7,
  p_stale_claim_minutes integer default 30,
  p_claim_token uuid default null
)
returns setof ads.overstock_selections
language plpgsql
security definer
set search_path = pg_catalog, ads
as $$
declare
  v_run_company uuid;
  v_run_week_start date;
  v_run_is_uat boolean;
  v_token uuid := coalesce(p_claim_token, pg_catalog.gen_random_uuid());
  v_row ads.overstock_selections%rowtype;
  v_existing_run_posts integer := 0;
  v_existing_run_claims integer := 0;
  v_posts_claimed integer := 0;
  v_seen_skus text[] := '{}'::text[];
  v_persisted_run_skus text[] := '{}'::text[];
  v_consumed_norm text[];
  v_unique_skus text[];
  v_unconsumed_skus text[];
  v_reusable_skus text[];
  v_candidate_skus text[];
  v_alloc_skus text[];
  v_remaining_posts integer;
  v_alloc_posts integer;
  v_sku text;
  v_norm text;
begin
  if p_max_posts is null or p_max_posts <= 0 then
    return;
  end if;

  -- Validate target run exists, belongs to p_company_id, and matches UAT/production scope
  select cr.company_id, cr.week_start
  into v_run_company, v_run_week_start
  from ads.content_runs cr
  where cr.id = p_run_id;

  if v_run_company is null or v_run_company <> p_company_id then
    raise exception 'Campaign run % does not exist or does not belong to company %', p_run_id, p_company_id;
  end if;

  v_run_is_uat := (v_run_week_start >= date '2099-01-01');
  if v_run_is_uat <> p_include_uat then
    raise exception 'Campaign run % scope mismatch (week_start %, include_uat %)', p_run_id, v_run_week_start, p_include_uat;
  end if;

  -- Serialize queue claims per (company_id, is_uat) to prevent cross-row same-SKU races
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('ads.overstock_queue:' || p_company_id::text || ':' || p_include_uat::text, 0)
  );

  -- Reconcile abandoned claims against durable ads.posts BEFORE releasing or reallocating
  perform *
  from ads.reconcile_abandoned_overstock_claims(
    p_company_id,
    p_include_uat,
    p_stale_claim_minutes
  );

  -- Enforce cumulative campaign cap across repeated claims for the SAME p_run_id
  select pg_catalog.count(*)::integer
  into v_existing_run_posts
  from ads.posts p
  where p.company_id = p_company_id
    and p.run_id = p_run_id
    and p.overstock_selection_id is not null;

  select coalesce(pg_catalog.sum(os.claimed_post_count), 0)::integer
  into v_existing_run_claims
  from ads.overstock_selections os
  where os.company_id = p_company_id
    and os.is_uat = p_include_uat
    and os.status = 'claiming'
    and os.claimed_by_run_id = p_run_id;

  v_posts_claimed := v_existing_run_posts + v_existing_run_claims;
  if v_posts_claimed >= p_max_posts then
    return;
  end if;

  -- Seed v_seen_skus with all SKUs currently locked in active 'claiming' rows for this company + scope
  select coalesce(pg_catalog.array_agg(distinct pg_catalog.upper(pg_catalog.btrim(s))), '{}'::text[])
  into v_seen_skus
  from ads.overstock_selections os,
       lateral pg_catalog.unnest(
         case when coalesce(pg_catalog.array_length(os.claimed_skus, 1), 0) > 0
              then os.claimed_skus
              else os.skus
         end
       ) as s
  where os.company_id = p_company_id
    and os.is_uat = p_include_uat
    and os.status = 'claiming';

  -- Also seed v_seen_skus with SKUs already persisted in ads.posts for this same run
  select coalesce(
    pg_catalog.array_agg(distinct pg_catalog.upper(pg_catalog.btrim(p.overstock_sku)))
      filter (where p.overstock_sku is not null and pg_catalog.btrim(p.overstock_sku) <> ''),
    '{}'::text[]
  )
  into v_persisted_run_skus
  from ads.posts p
  where p.company_id = p_company_id
    and p.run_id = p_run_id
    and p.overstock_selection_id is not null;

  foreach v_norm in array v_persisted_run_skus loop
    if not (v_norm = any(v_seen_skus)) then
      v_seen_skus := pg_catalog.array_append(v_seen_skus, v_norm);
    end if;
  end loop;

  -- Deterministically evaluate all eligible queued selections
  for v_row in
    select os.*
    from ads.overstock_selections os
    left join ads.overstock_selections rec
      on rec.id = os.source_recommendation_id
     and rec.company_id = os.company_id
    where os.company_id = p_company_id
      and os.status = 'queued'
      and os.is_uat = p_include_uat
      and (
        (p_include_uat = true and os.source_type = 'uat_queue')
        or (p_include_uat = false and os.source_type = 'manual_queue')
      )
      -- Evaluates NULL expires_at against created_at + configured validity days (default 7d)
      and coalesce(
        os.expires_at,
        os.created_at + pg_catalog.make_interval(days => greatest(1, coalesce(p_validity_days, 7)))
      ) > pg_catalog.now()
      and os.consumed_post_count < os.post_count
    order by
      os.priority asc,
      coalesce(os.opportunity_score, rec.opportunity_score, 0) desc,
      os.created_at asc,
      os.id asc
    for update of os skip locked
  loop
    exit when v_posts_claimed >= p_max_posts;

    v_remaining_posts := greatest(0, v_row.post_count - v_row.consumed_post_count);
    if v_remaining_posts <= 0 then
      continue;
    end if;

    -- Build normalized unique SKU list for this selection
    v_unique_skus := '{}'::text[];
    foreach v_sku in array v_row.skus loop
      v_norm := pg_catalog.upper(pg_catalog.btrim(v_sku));
      if v_norm <> '' and not (v_norm = any(v_unique_skus)) then
        v_unique_skus := pg_catalog.array_append(v_unique_skus, v_norm);
      end if;
    end loop;

    if coalesce(pg_catalog.array_length(v_unique_skus, 1), 0) = 0 then
      continue;
    end if;

    select coalesce(pg_catalog.array_agg(pg_catalog.upper(pg_catalog.btrim(cs))), '{}'::text[])
    into v_consumed_norm
    from pg_catalog.unnest(coalesce(v_row.consumed_skus, '{}'::text[])) as cs;

    -- Unconsumed & non-overlapping SKUs on this selection
    v_unconsumed_skus := '{}'::text[];
    v_reusable_skus := '{}'::text[];
    foreach v_norm in array v_unique_skus loop
      if not (v_norm = any(v_seen_skus)) then
        v_reusable_skus := pg_catalog.array_append(v_reusable_skus, v_norm);
        if not (v_norm = any(v_consumed_norm)) then
          v_unconsumed_skus := pg_catalog.array_append(v_unconsumed_skus, v_norm);
        end if;
      end if;
    end loop;

    -- Single-SKU or repeat-SKU multi-post selection (post_count > unique SKU count):
    -- cover unconsumed SKUs first, then allow reusing non-colliding SKUs across
    -- subsequent campaigns so partially consumed selections are never stuck queued.
    if v_row.post_count > pg_catalog.array_length(v_unique_skus, 1) then
      if coalesce(pg_catalog.array_length(v_unconsumed_skus, 1), 0) > 0 then
        v_candidate_skus := v_unconsumed_skus;
      else
        v_candidate_skus := v_reusable_skus;
      end if;

      if coalesce(pg_catalog.array_length(v_candidate_skus, 1), 0) = 0 then
        continue;
      end if;

      v_alloc_posts := least(v_remaining_posts, p_max_posts - v_posts_claimed);
      if v_alloc_posts <= 0 then
        exit;
      end if;

      v_alloc_skus := v_candidate_skus[1 : least(v_alloc_posts, pg_catalog.array_length(v_candidate_skus, 1))];
    else
      -- Standard multi-SKU 1-post-per-SKU selection: only allocate unconsumed, non-overlapping SKUs
      if coalesce(pg_catalog.array_length(v_unconsumed_skus, 1), 0) = 0 then
        continue;
      end if;

      v_alloc_posts := least(
        v_remaining_posts,
        p_max_posts - v_posts_claimed,
        pg_catalog.array_length(v_unconsumed_skus, 1)
      );
      if v_alloc_posts <= 0 then
        continue;
      end if;

      v_alloc_skus := v_unconsumed_skus[1 : v_alloc_posts];
    end if;

    update ads.overstock_selections
    set status = 'claiming',
        claimed_by_run_id = p_run_id,
        claimed_at = pg_catalog.now(),
        claim_token = v_token,
        claimed_skus = v_alloc_skus,
        claimed_post_count = v_alloc_posts
    where id = v_row.id
    returning * into v_row;

    foreach v_norm in array v_alloc_skus loop
      if not (v_norm = any(v_seen_skus)) then
        v_seen_skus := pg_catalog.array_append(v_seen_skus, v_norm);
      end if;
    end loop;

    v_posts_claimed := v_posts_claimed + v_alloc_posts;
    return next v_row;
  end loop;
end;
$$;

-- Post-verified, claim-token-fenced, partial-safe, idempotent consumption RPC
create or replace function ads.consume_overstock_selections(
  p_company_id uuid,
  p_run_id uuid,
  p_claim_token uuid
)
returns table (
  selection_id uuid,
  final_status text,
  persisted_posts integer,
  total_consumed_posts integer
)
language plpgsql
security definer
set search_path = pg_catalog, ads
as $$
declare
  v_run_company uuid;
  v_run_week_start date;
  v_run_is_uat boolean;
  v_row ads.overstock_selections%rowtype;
  v_run_persisted_count integer;
  v_total_persisted_count integer;
  v_total_persisted_skus text[];
  v_new_consumed_posts integer;
  v_new_consumed_skus text[];
  v_sku text;
  v_next_status text;
begin
  if p_claim_token is null then
    raise exception 'claim_token is required to consume claimed overstock selections';
  end if;

  select cr.company_id, cr.week_start
  into v_run_company, v_run_week_start
  from ads.content_runs cr
  where cr.id = p_run_id;

  if v_run_company is null or v_run_company <> p_company_id then
    raise exception 'Campaign run % does not exist or does not belong to company %', p_run_id, p_company_id;
  end if;

  v_run_is_uat := (v_run_week_start >= date '2099-01-01');
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('ads.overstock_queue:' || p_company_id::text || ':' || v_run_is_uat::text, 0)
  );

  for v_row in
    select *
    from ads.overstock_selections
    where company_id = p_company_id
      and is_uat = v_run_is_uat
      and claimed_by_run_id = p_run_id
      and claim_token = p_claim_token
      and status = 'claiming'
    for update
  loop
    select pg_catalog.count(*)::integer
    into v_run_persisted_count
    from ads.posts p
    where p.company_id = p_company_id
      and p.run_id = p_run_id
      and p.overstock_selection_id = v_row.id;

    select
      pg_catalog.count(*)::integer,
      coalesce(
        pg_catalog.array_agg(distinct pg_catalog.upper(pg_catalog.btrim(p.overstock_sku)))
          filter (where p.overstock_sku is not null and pg_catalog.btrim(p.overstock_sku) <> ''),
        '{}'::text[]
      )
    into v_total_persisted_count, v_total_persisted_skus
    from ads.posts p
    where p.company_id = p_company_id
      and p.overstock_selection_id = v_row.id;

    if v_run_persisted_count <= 0 then
      update ads.overstock_selections
      set status = 'queued',
          claimed_by_run_id = null,
          claimed_at = null,
          claim_token = null,
          claimed_skus = '{}'::text[],
          claimed_post_count = 0
      where id = v_row.id;

      selection_id := v_row.id;
      final_status := 'queued';
      persisted_posts := 0;
      total_consumed_posts := v_row.consumed_post_count;
      return next;
      continue;
    end if;

    v_new_consumed_skus := coalesce(v_row.consumed_skus, '{}'::text[]);
    foreach v_sku in array v_total_persisted_skus loop
      if not (v_sku = any(v_new_consumed_skus)) then
        v_new_consumed_skus := pg_catalog.array_append(v_new_consumed_skus, v_sku);
      end if;
    end loop;

    -- Idempotent total derived from durable ads.posts rows (never double-counts across retries)
    v_new_consumed_posts := least(
      v_row.post_count,
      greatest(v_row.consumed_post_count, v_total_persisted_count)
    );

    -- Only mark fully consumed when ALL requested posts have been persisted;
    -- partial multi-SKU/multi-post selections return to queued for the remainder.
    if v_new_consumed_posts >= v_row.post_count then
      v_next_status := 'consumed';
    else
      v_next_status := 'queued';
    end if;

    update ads.overstock_selections
    set status = v_next_status,
        consumed_post_count = v_new_consumed_posts,
        consumed_skus = v_new_consumed_skus,
        consumed_by_run_id = case when v_next_status = 'consumed' then p_run_id else consumed_by_run_id end,
        consumed_at = case when v_next_status = 'consumed' then pg_catalog.now() else consumed_at end,
        claimed_by_run_id = null,
        claimed_at = null,
        claim_token = null,
        claimed_skus = '{}'::text[],
        claimed_post_count = 0
    where id = v_row.id;

    if v_next_status = 'consumed' and v_row.source_recommendation_id is not null then
      update ads.overstock_selections
      set consumed_by_run_id = p_run_id,
          consumed_at = pg_catalog.now()
      where id = v_row.source_recommendation_id
        and company_id = p_company_id
        and source_type in ('overstock_score', 'uat_overstock_score');
    end if;

    selection_id := v_row.id;
    final_status := v_next_status;
    persisted_posts := v_run_persisted_count;
    total_consumed_posts := v_new_consumed_posts;
    return next;
  end loop;
end;
$$;

-- Single-transaction atomic concept persistence + claim-token enforcement + selection consumption.
-- Prevents TOCTOU races where a stale worker checks claim_token and later writes to ads.posts.
create or replace function ads.persist_run_concepts_and_consume_overstock(
  p_company_id uuid,
  p_run_id uuid,
  p_claim_token uuid,
  p_posts jsonb
)
returns table (
  inserted_post_count integer,
  selection_id uuid,
  final_status text,
  persisted_posts integer,
  total_consumed_posts integer
)
language plpgsql
security definer
set search_path = pg_catalog, ads
as $$
declare
  v_run_company uuid;
  v_run_week_start date;
  v_run_is_uat boolean;
  v_item jsonb;
  v_sel_req record;
  v_sel ads.overstock_selections%rowtype;
  v_inserted integer := 0;
  v_row_added integer := 0;
  v_has_overstock_posts boolean := false;
  v_consumed record;
  v_consumed_emitted boolean := false;
begin
  if p_posts is null or pg_catalog.jsonb_typeof(p_posts) <> 'array' then
    raise exception 'p_posts must be a JSON array';
  end if;

  select cr.company_id, cr.week_start
  into v_run_company, v_run_week_start
  from ads.content_runs cr
  where cr.id = p_run_id;

  if v_run_company is null or v_run_company <> p_company_id then
    raise exception 'Campaign run % does not exist or does not belong to company %', p_run_id, p_company_id;
  end if;

  v_run_is_uat := (v_run_week_start >= date '2099-01-01');
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('ads.overstock_queue:' || p_company_id::text || ':' || v_run_is_uat::text, 0)
  );

  -- Atomically validate ownership & claimed_post_count for every referenced overstock selection
  for v_sel_req in
    select
      (elem->>'overstock_selection_id')::uuid as req_selection_id,
      pg_catalog.count(*)::integer as req_post_count
    from pg_catalog.jsonb_array_elements(p_posts) as elem
    where nullif(elem->>'overstock_selection_id', '') is not null
    group by (elem->>'overstock_selection_id')::uuid
  loop
    v_has_overstock_posts := true;
    if p_claim_token is null then
      raise exception 'claim_token is required to persist overstock concepts for selection %', v_sel_req.req_selection_id;
    end if;

    select * into v_sel
    from ads.overstock_selections
    where id = v_sel_req.req_selection_id
    for update;

    if v_sel.id is null
       or v_sel.company_id <> p_company_id
       or v_sel.is_uat <> v_run_is_uat
       or v_sel.status <> 'claiming'
       or v_sel.claimed_by_run_id is distinct from p_run_id
       or v_sel.claim_token is distinct from p_claim_token then
      raise exception 'Stale or invalid claim_token for overstock selection % on run %',
        v_sel_req.req_selection_id, p_run_id;
    end if;

    if v_sel_req.req_post_count > v_sel.claimed_post_count then
      raise exception 'Attempted to persist % posts for selection %, exceeding claimed_post_count %',
        v_sel_req.req_post_count, v_sel_req.req_selection_id, v_sel.claimed_post_count;
    end if;
  end loop;

  if v_has_overstock_posts then
    perform pg_catalog.set_config('ads.current_overstock_claim_token', p_claim_token::text, true);
  end if;

  for v_item in
    select elem from pg_catalog.jsonb_array_elements(p_posts) as elem
  loop
    insert into ads.posts (
      company_id,
      run_id,
      platform,
      content_type,
      content_category,
      concept,
      featured_product_id,
      voice_over_script,
      suggested_time_tag,
      gate1_status,
      gate2_status,
      pipeline_stage,
      hashtags,
      overstock_recommendation_id,
      overstock_selection_id,
      overstock_sku,
      overstock_slot_index,
      overstock_inventory_snapshot,
      overstock_strategy,
      promotion_id,
      advertised_price,
      creative_brief,
      production_mode,
      creative_style,
      aspect_ratio
    ) values (
      p_company_id,
      p_run_id,
      v_item->>'platform',
      v_item->>'content_type',
      v_item->>'content_category',
      v_item->>'concept',
      nullif(v_item->>'featured_product_id', '')::uuid,
      v_item->>'voice_over_script',
      v_item->>'suggested_time_tag',
      coalesce(nullif(v_item->>'gate1_status', ''), 'pending'),
      coalesce(nullif(v_item->>'gate2_status', ''), 'pending'),
      coalesce(nullif(v_item->>'pipeline_stage', ''), 'ideation'),
      coalesce(
        (select pg_catalog.array_agg(h) from pg_catalog.jsonb_array_elements_text(coalesce(v_item->'hashtags', '[]'::jsonb)) as h),
        '{}'::text[]
      ),
      nullif(v_item->>'overstock_recommendation_id', '')::uuid,
      nullif(v_item->>'overstock_selection_id', '')::uuid,
      nullif(v_item->>'overstock_sku', ''),
      case when nullif(v_item->>'overstock_slot_index', '') is not null then (v_item->>'overstock_slot_index')::integer else null end,
      v_item->'overstock_inventory_snapshot',
      v_item->'overstock_strategy',
      nullif(v_item->>'promotion_id', '')::uuid,
      case when nullif(v_item->>'advertised_price', '') is not null then (v_item->>'advertised_price')::numeric else null end,
      v_item->'creative_brief',
      nullif(v_item->>'production_mode', ''),
      nullif(v_item->>'creative_style', ''),
      nullif(v_item->>'aspect_ratio', '')
    )
    on conflict do nothing;

    get diagnostics v_row_added = row_count;
    v_inserted := v_inserted + v_row_added;
  end loop;

  if p_claim_token is not null then
    for v_consumed in
      select * from ads.consume_overstock_selections(p_company_id, p_run_id, p_claim_token)
    loop
      v_consumed_emitted := true;
      inserted_post_count := v_inserted;
      selection_id := v_consumed.selection_id;
      final_status := v_consumed.final_status;
      persisted_posts := v_consumed.persisted_posts;
      total_consumed_posts := v_consumed.total_consumed_posts;
      return next;
    end loop;
  end if;

  if not v_consumed_emitted then
    inserted_post_count := v_inserted;
    selection_id := null;
    final_status := null;
    persisted_posts := 0;
    total_consumed_posts := 0;
    return next;
  end if;
end;
$$;

-- Claim-token-fenced release RPC (stale workers cannot release a newer worker's claim)
create or replace function ads.release_overstock_claims(
  p_company_id uuid,
  p_run_id uuid,
  p_claim_token uuid
)
returns integer
language plpgsql
security definer
set search_path = pg_catalog, ads
as $$
declare
  v_run_company uuid;
  v_run_week_start date;
  v_run_is_uat boolean;
  v_count integer;
begin
  if p_claim_token is null then
    return 0;
  end if;

  select cr.company_id, cr.week_start
  into v_run_company, v_run_week_start
  from ads.content_runs cr
  where cr.id = p_run_id;

  if v_run_company is null or v_run_company <> p_company_id then
    raise exception 'Campaign run % does not exist or does not belong to company %', p_run_id, p_company_id;
  end if;

  v_run_is_uat := (v_run_week_start >= date '2099-01-01');
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('ads.overstock_queue:' || p_company_id::text || ':' || v_run_is_uat::text, 0)
  );

  update ads.overstock_selections
  set status = 'queued',
      claimed_by_run_id = null,
      claimed_at = null,
      claim_token = null,
      claimed_skus = '{}'::text[],
      claimed_post_count = 0
  where company_id = p_company_id
    and is_uat = v_run_is_uat
    and claimed_by_run_id = p_run_id
    and claim_token = p_claim_token
    and status = 'claiming';

  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

-- Hardened permissions: explicitly revoke from PUBLIC, anon, authenticated; grant only service_role
revoke all on function ads.reconcile_abandoned_overstock_claims(uuid, boolean, integer) from public, anon, authenticated;
grant execute on function ads.reconcile_abandoned_overstock_claims(uuid, boolean, integer) to service_role;

revoke all on function ads.claim_overstock_selections(uuid, uuid, integer, boolean, integer, integer, uuid) from public, anon, authenticated;
grant execute on function ads.claim_overstock_selections(uuid, uuid, integer, boolean, integer, integer, uuid) to service_role;

revoke all on function ads.consume_overstock_selections(uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function ads.consume_overstock_selections(uuid, uuid, uuid) to service_role;

revoke all on function ads.persist_run_concepts_and_consume_overstock(uuid, uuid, uuid, jsonb) from public, anon, authenticated;
grant execute on function ads.persist_run_concepts_and_consume_overstock(uuid, uuid, uuid, jsonb) to service_role;

revoke all on function ads.release_overstock_claims(uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function ads.release_overstock_claims(uuid, uuid, uuid) to service_role;

commit;
