import { readFileSync } from "fs";
import { resolve } from "path";
import { PGlite } from "@electric-sql/pglite";
import { describe, expect, it } from "vitest";

const MIGRATION_SQL = readFileSync(
  resolve(
    process.cwd(),
    "supabase/migrations/20261212120000_phase4a_creative_documents.sql"
  ),
  "utf8"
);

const COMP_A = "46b83ebf-dd3e-495a-a0ef-aed3d0155e0c";
const COMP_B = "11111111-1111-4111-8111-111111111111";
const PHOTO_A = "31fc8074-d9cf-40ef-952e-11ebc4fb29b0";
const PHOTO_B = "22222222-2222-4222-8222-222222222222";
const POST_A = "664c89c2-4899-47c1-aeaf-72290ae37386";
const POST_B = "33333333-3333-4333-8333-333333333333";
const DOC_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const DOC_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const VERSION_A = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const PHOTO_URL = "https://cdn.example.test/tropical-battery/products/96ma807.png";
const LOGO_URL = "https://cdn.example.test/brand-assets/tropical-battery/logo.png";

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

  create table ads.brand_configs (
    company_id uuid primary key references ads.companies(id) on delete cascade,
    logo_url text
  );

  create table ads.product_photos (
    id uuid primary key,
    company_id uuid not null references ads.companies(id) on delete cascade,
    name text not null,
    photo_url text,
    optimized_url text,
    thumbnail_url text
  );

  create table ads.posts (
    id uuid primary key,
    company_id uuid not null references ads.companies(id) on delete cascade,
    image_url text,
    updated_at timestamptz not null default now()
  );

  create or replace function ads.touch_updated_at()
  returns trigger
  language plpgsql
  as $$
  begin
    new.updated_at = now();
    return new;
  end;
  $$;

  insert into ads.companies (id, slug, name) values
    ('${COMP_A}', 'tropical-battery', 'Tropical Battery'),
    ('${COMP_B}', 'other-company', 'Other Company');
  insert into ads.brand_configs (company_id, logo_url) values
    ('${COMP_A}', '${LOGO_URL}'),
    ('${COMP_B}', 'https://cdn.example.test/brand-assets/other-company/logo.png');
  insert into ads.product_photos (id, company_id, name, photo_url, optimized_url, thumbnail_url) values
    ('${PHOTO_A}', '${COMP_A}', '96MA807', '${PHOTO_URL}', '${PHOTO_URL}', '${PHOTO_URL}'),
    ('${PHOTO_B}', '${COMP_B}', 'OTHER', 'https://cdn.example.test/other-company/products/other.png', null, null);
  insert into ads.posts (id, company_id, image_url) values
    ('${POST_A}', '${COMP_A}', 'https://example.test/live.jpg'),
    ('${POST_B}', '${COMP_B}', 'https://example.test/other-live.jpg');
`;

const ORIGINAL_PHASE4A_SQL = `
  create table ads.creative_documents (
    id uuid primary key default gen_random_uuid(),
    company_id uuid not null references ads.companies(id) on delete cascade,
    post_id uuid null references ads.posts(id) on delete set null,
    schema_version integer not null default 1,
    kind text not null default 'still',
    status text not null default 'draft',
    revision integer not null default 1,
    layout_id text not null,
    aspect_ratio text not null,
    production_mode text not null,
    creative_style text null,
    document jsonb not null,
    submitted_version_id uuid null,
    created_by uuid null,
    updated_by uuid null,
    submitted_at timestamptz null,
    submitted_by uuid null,
    archived_at timestamptz null,
    archived_by uuid null,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now()
  );
  create table ads.creative_versions (
    id uuid primary key default gen_random_uuid(),
    document_id uuid not null references ads.creative_documents(id) on delete cascade,
    company_id uuid not null references ads.companies(id) on delete cascade,
    post_id uuid null references ads.posts(id) on delete set null,
    revision integer not null,
    schema_version integer not null default 1,
    document jsonb not null,
    preview_storage_path text null,
    final_storage_path text null,
    validation jsonb not null default '{}'::jsonb,
    submitted boolean not null default false,
    created_by uuid null,
    created_at timestamptz not null default now()
  );
  create table ads.creative_templates (
    id uuid primary key default gen_random_uuid(),
    company_id uuid not null references ads.companies(id) on delete cascade,
    slug text not null,
    name text not null,
    layout_id text not null,
    aspect_ratio text not null default '1:1',
    production_mode text not null default 'protected_product',
    document jsonb not null,
    active boolean not null default true,
    created_by uuid null,
    updated_by uuid null,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now()
  );
  grant select, insert, update, delete on table ads.creative_documents to service_role;
  grant select, insert, delete on table ads.creative_versions to service_role;
  grant select, insert, update, delete on table ads.creative_templates to service_role;
`;

type DocumentJson = {
  schemaVersion: number;
  id: string;
  companyId: string;
  postId: string | null;
  kind: string;
  status: string;
  revision: number;
  layoutId: string;
  aspectRatio: string;
  productionMode: string;
  creativeStyle: string | null;
  assets: {
    logoUrl?: string | null;
    productPhotoId?: string | null;
    productPhotoUrl?: string | null;
    originalArtworkUrl?: string | null;
    backgroundPlateUrl?: string | null;
  };
  layers?: Array<{ payload?: { productPhotoId?: string; assetRef?: string | null } }>;
};

function documentJson(overrides: Partial<DocumentJson> = {}): DocumentJson {
  return {
    schemaVersion: 1,
    id: DOC_A,
    companyId: COMP_A,
    postId: POST_A,
    kind: "still",
    status: "draft",
    revision: 1,
    layoutId: "product_spotlight",
    aspectRatio: "1:1",
    productionMode: "protected_product",
    creativeStyle: null,
    assets: {
      logoUrl: LOGO_URL,
      productPhotoId: PHOTO_A,
      productPhotoUrl: PHOTO_URL,
      originalArtworkUrl: "https://example.test/live.jpg",
    },
    ...overrides,
  };
}

async function createBaselineDb(): Promise<PGlite> {
  const db = new PGlite();
  await db.exec(BASELINE_SCHEMA_SQL);
  return db;
}

async function createMigratedDb(): Promise<PGlite> {
  const db = await createBaselineDb();
  await db.exec(MIGRATION_SQL);
  await db.exec(MIGRATION_SQL);
  return db;
}

async function insertDraft(
  db: PGlite,
  document: DocumentJson,
  extras: { companyId?: string; postId?: string | null } = {}
): Promise<void> {
  await db.query(
    `insert into ads.creative_documents
      (id, company_id, post_id, schema_version, kind, status, revision, layout_id, aspect_ratio, production_mode, creative_style, document)
     values ($1, $2, $3, 1, 'still', $4, $5, 'product_spotlight', '1:1', 'protected_product', null, $6::jsonb)`,
    [
      document.id,
      extras.companyId ?? document.companyId,
      extras.postId === undefined ? document.postId : extras.postId,
      document.status,
      document.revision,
      JSON.stringify(document),
    ]
  );
}

describe("Phase 4A creative document migration", () => {
  it("applies additively, keeps posts untouched, and remains repeatable", { timeout: 60_000 }, async () => {
    const db = await createMigratedDb();

    const shared = await db.query<{ def: string }>(
      "select pg_get_functiondef('ads.touch_updated_at'::regproc) as def"
    );
    expect(shared.rows[0]?.def).toMatch(/NEW.updated_at = now\(\)/i);
    expect(MIGRATION_SQL).not.toMatch(/CREATE OR REPLACE FUNCTION ads\.touch_updated_at\(\)/);

    const post = await db.query<{ image_url: string }>(
      "select image_url from ads.posts where id = $1",
      [POST_A]
    );
    expect(post.rows[0]?.image_url).toBe("https://example.test/live.jpg");

    await insertDraft(db, documentJson());
    const inserted = await db.query<{ id: string; revision: number; status: string }>(
      "select id, revision, status from ads.creative_documents where id = $1",
      [DOC_A]
    );
    expect(inserted.rows[0]).toMatchObject({ id: DOC_A, revision: 1, status: "draft" });
  });

  it("upgrades original Phase 4A objects without cascading history away", { timeout: 60_000 }, async () => {
    const db = await createBaselineDb();
    await db.exec(ORIGINAL_PHASE4A_SQL);
    await db.exec(MIGRATION_SQL);

    const fks = await db.query<{ conname: string; def: string }>(
      `select conname, pg_get_constraintdef(oid) as def
       from pg_constraint
       where conname in (
         'creative_documents_company_id_fkey',
         'creative_documents_post_id_fkey',
         'creative_documents_submitted_version_id_fkey',
         'creative_versions_document_id_fkey',
         'creative_versions_post_id_fkey',
         'creative_templates_company_id_fkey'
       )
       order by conname`
    );
    expect(fks.rows.every((row) => /ON DELETE RESTRICT/i.test(row.def))).toBe(true);
    expect(fks.rows.some((row) => row.conname === "creative_documents_submitted_version_id_fkey")).toBe(true);

    const grants = await db.query<{ table_name: string; privilege_type: string }>(
      `select table_name, privilege_type
       from information_schema.role_table_grants
       where grantee = 'service_role'
         and table_schema = 'ads'
         and table_name in ('creative_documents', 'creative_versions')
       order by table_name, privilege_type`
    );
    expect(grants.rows.filter((row) => row.table_name === "creative_versions").map((row) => row.privilege_type)).toEqual([
      "INSERT",
      "SELECT",
    ]);
    expect(grants.rows.some((row) => row.table_name === "creative_documents" && row.privilege_type === "DELETE")).toBe(
      false
    );
  });

  it("rolls back an uncommitted apply and can be applied afterwards", { timeout: 60_000 }, async () => {
    const db = await createBaselineDb();
    const body = MIGRATION_SQL.replace(/^\s*BEGIN;\s*/i, "").replace(/\s*COMMIT;\s*$/i, "");
    await db.exec("BEGIN");
    await db.exec(body);
    await db.exec("ROLLBACK");

    const missing = await db.query<{ exists: boolean }>(
      "select to_regclass('ads.creative_documents') is not null as exists"
    );
    expect(missing.rows[0]?.exists).toBe(false);

    await db.exec(MIGRATION_SQL);
    const present = await db.query<{ exists: boolean }>(
      "select to_regclass('ads.creative_documents') is not null as exists"
    );
    expect(present.rows[0]?.exists).toBe(true);
    const live = await db.query<{ image_url: string }>(
      "select image_url from ads.posts where id = $1",
      [POST_A]
    );
    expect(live.rows[0]?.image_url).toBe("https://example.test/live.jpg");
  });

  it("enforces ownership, asset isolation, version integrity, revisions, archival, and lifecycle", { timeout: 60_000 }, async () => {
    const db = await createMigratedDb();
    await insertDraft(db, documentJson());

    await db.query(
      `insert into ads.creative_versions
        (id, document_id, company_id, post_id, revision, document, submitted, final_storage_path)
       values ($1, $2, $3, $4, 1, $5::jsonb, true, $6)`,
      [VERSION_A, DOC_A, COMP_A, POST_A, JSON.stringify(documentJson()), `${COMP_A}/creative/${DOC_A}/v1-final.jpg`]
    );

    await expect(
      db.query("update ads.creative_versions set submitted = false where id = $1", [VERSION_A])
    ).rejects.toThrow(/immutable/i);
    await expect(db.query("delete from ads.creative_versions where id = $1", [VERSION_A])).rejects.toThrow(
      /cannot be deleted/i
    );
    await expect(db.query("delete from ads.creative_documents where id = $1", [DOC_A])).rejects.toThrow(
      /archive the document instead/i
    );

    await expect(
      db.query(`update ads.creative_documents set document = $2::jsonb where id = $1`, [
        DOC_A,
        JSON.stringify(documentJson({ revision: 2 })),
      ])
    ).rejects.toThrow(/revision/i);

    await expect(
      db.query(`update ads.creative_documents set revision = 3, document = $2::jsonb where id = $1`, [
        DOC_A,
        JSON.stringify(documentJson({ revision: 3 })),
      ])
    ).rejects.toThrow(/revision/i);

    await db.query(
      `update ads.creative_documents
       set revision = 2, document = $2::jsonb
       where id = $1 and revision = 1`,
      [DOC_A, JSON.stringify(documentJson({ revision: 2 }))]
    );
    const stale = await db.query(
      `update ads.creative_documents
       set revision = 2, document = $2::jsonb
       where id = $1 and revision = 1
       returning id`,
      [DOC_A, JSON.stringify(documentJson({ revision: 2 }))]
    );
    expect(stale.rows).toHaveLength(0);
    await expect(
      db.query(
        `update ads.creative_documents
         set revision = 2, document = $2::jsonb
         where id = $1`,
        [DOC_A, JSON.stringify(documentJson({ revision: 2 }))]
      )
    ).rejects.toThrow(/revision/i);

    await expect(
      insertDraft(
        db,
        documentJson({
          id: DOC_B,
          companyId: COMP_B,
          postId: POST_A,
          assets: { productPhotoId: PHOTO_B, productPhotoUrl: "https://cdn.example.test/other-company/products/other.png" },
        }),
        { companyId: COMP_B, postId: POST_A }
      )
    ).rejects.toThrow(/same company/i);

    await expect(
      insertDraft(
        db,
        documentJson({
          id: DOC_B,
          companyId: COMP_B,
          postId: null,
          assets: { productPhotoId: PHOTO_A, productPhotoUrl: PHOTO_URL },
        }),
        { companyId: COMP_B, postId: null }
      )
    ).rejects.toThrow(/same company/i);

    await expect(
      insertDraft(
        db,
        documentJson({
          id: DOC_B,
          postId: null,
          assets: {
            logoUrl: "https://evil.example/steal.png",
            productPhotoId: PHOTO_A,
            productPhotoUrl: PHOTO_URL,
          },
        }),
        { postId: null }
      )
    ).rejects.toThrow(/not owned by this company/i);

    await expect(
      insertDraft(
        db,
        documentJson({
          id: DOC_B,
          postId: null,
          assets: { productPhotoId: PHOTO_A, productPhotoUrl: PHOTO_URL },
          layers: [{ payload: { productPhotoId: PHOTO_B, assetRef: PHOTO_URL } }],
        }),
        { postId: null }
      )
    ).rejects.toThrow(/same company/i);

    await expect(
      db.query(
        `insert into ads.creative_versions
          (document_id, company_id, post_id, revision, document, submitted)
         values ($1, $2, $3, 2, $4::jsonb, true)`,
        [DOC_A, COMP_B, POST_A, JSON.stringify(documentJson({ revision: 2, companyId: COMP_B }))]
      )
    ).rejects.toThrow(/parent document|same company|companyId/i);

    await expect(
      db.query(
        `insert into ads.creative_documents
          (id, company_id, post_id, layout_id, aspect_ratio, production_mode, status, submitted_version_id, document)
         values ($1, $2, $3, 'product_spotlight', '1:1', 'protected_product', 'submitted', $4, $5::jsonb)`,
        [
          DOC_B,
          COMP_A,
          POST_A,
          VERSION_A,
          JSON.stringify(documentJson({ id: DOC_B, status: "submitted" })),
        ]
      )
    ).rejects.toThrow(/created as drafts|submission/i);

    await expect(
      db.query(
        `update ads.creative_documents
         set status = 'submitted', revision = 3, submitted_version_id = $2,
             document = $3::jsonb
         where id = $1`,
        [
          DOC_A,
          "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
          JSON.stringify(documentJson({ revision: 3, status: "submitted" })),
        ]
      )
    ).rejects.toThrow(/existing creative version|submitted_version_id/i);

    const otherVersion = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
    await insertDraft(
      db,
      documentJson({
        id: DOC_B,
        postId: null,
        assets: { productPhotoId: PHOTO_A, productPhotoUrl: PHOTO_URL, logoUrl: LOGO_URL },
      }),
      { postId: null }
    );
    await db.query(
      `insert into ads.creative_versions
        (id, document_id, company_id, revision, document, submitted)
       values ($1, $2, $3, 1, $4::jsonb, true)`,
      [
        otherVersion,
        DOC_B,
        COMP_A,
        JSON.stringify(
          documentJson({
            id: DOC_B,
            postId: null,
            assets: { productPhotoId: PHOTO_A, productPhotoUrl: PHOTO_URL, logoUrl: LOGO_URL },
          })
        ),
      ]
    );
    await expect(
      db.query(
        `update ads.creative_documents
         set status = 'submitted', revision = 3, submitted_version_id = $2,
             document = $3::jsonb
         where id = $1`,
        [DOC_A, otherVersion, JSON.stringify(documentJson({ revision: 3, status: "submitted" }))]
      )
    ).rejects.toThrow(/same document and company/i);

    await db.query(
      `update ads.creative_documents
       set status = 'submitted', revision = 3, submitted_version_id = $2, submitted_at = now(),
           document = $3::jsonb
       where id = $1`,
      [DOC_A, VERSION_A, JSON.stringify(documentJson({ revision: 3, status: "submitted" }))]
    );
    const submitted = await db.query<{ status: string; submitted_version_id: string }>(
      "select status, submitted_version_id from ads.creative_documents where id = $1",
      [DOC_A]
    );
    expect(submitted.rows[0]).toMatchObject({ status: "submitted", submitted_version_id: VERSION_A });

    await expect(
      db.query(
        `update ads.creative_documents
         set status = 'draft', revision = 4, submitted_version_id = null,
             document = $2::jsonb
         where id = $1`,
        [DOC_A, JSON.stringify(documentJson({ revision: 4, status: "draft" }))]
      )
    ).rejects.toThrow(/cannot be edited as working drafts|lifecycle/i);

    await expect(
      db.query(
        `update ads.creative_documents
         set status = 'archived', document = $2::jsonb
         where id = $1`,
        [DOC_A, JSON.stringify(documentJson({ revision: 3, status: "archived" }))]
      )
    ).rejects.toThrow(/revision/i);

    await db.query(
      `update ads.creative_documents
       set status = 'archived', revision = 4, archived_at = now(),
           document = $2::jsonb
       where id = $1 and revision = 3`,
      [DOC_A, JSON.stringify(documentJson({ revision: 4, status: "archived" }))]
    );
    await expect(
      db.query(
        `update ads.creative_documents
         set status = 'draft', revision = 5, document = $2::jsonb
         where id = $1`,
        [DOC_A, JSON.stringify(documentJson({ revision: 5, status: "draft" }))]
      )
    ).rejects.toThrow(/archived creative documents are immutable/i);

    await expect(db.query("delete from ads.posts where id = $1", [POST_A])).rejects.toThrow(/restrict|foreign key/i);

    await db.query(
      `insert into ads.creative_templates
        (company_id, slug, name, layout_id, aspect_ratio, production_mode, document)
       values ($1, 'spotlight', 'Spotlight', 'product_spotlight', '1:1', 'protected_product', $2::jsonb)`,
      [
        COMP_A,
        JSON.stringify({
          companyId: COMP_A,
          layoutId: "product_spotlight",
          aspectRatio: "1:1",
          productionMode: "protected_product",
          assets: { productPhotoId: PHOTO_A, productPhotoUrl: PHOTO_URL, logoUrl: LOGO_URL },
        }),
      ]
    );
    await expect(
      db.query(
        `insert into ads.creative_templates
          (company_id, slug, name, layout_id, document)
         values ($1, 'stolen', 'Stolen', 'product_spotlight', $2::jsonb)`,
        [
          COMP_B,
          JSON.stringify({
            companyId: COMP_B,
            assets: { productPhotoId: PHOTO_A, productPhotoUrl: PHOTO_URL },
          }),
        ]
      )
    ).rejects.toThrow(/same company/i);

    const live = await db.query<{ image_url: string }>(
      "select image_url from ads.posts where id = $1",
      [POST_A]
    );
    expect(live.rows[0]?.image_url).toBe("https://example.test/live.jpg");
  });
});
