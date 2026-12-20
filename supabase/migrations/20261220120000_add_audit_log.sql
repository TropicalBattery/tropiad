-- Application audit log (append-only). ads schema only, additive, idempotent.
-- Writes happen server-side through the admin (service_role) client.

CREATE TABLE IF NOT EXISTS ads.audit_log (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_email text,
  actor_role text,
  action text NOT NULL,
  entity_type text,
  entity_id uuid,
  metadata jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS audit_log_created_at_idx
  ON ads.audit_log (created_at DESC);

CREATE INDEX IF NOT EXISTS audit_log_entity_idx
  ON ads.audit_log (entity_type, entity_id);

COMMENT ON TABLE ads.audit_log IS
  'App audit log. Append-only record of user and system actions (approvals, publishing, uploads, role changes). Written server-side via the service role; no update or delete.';

ALTER TABLE ads.audit_log ENABLE ROW LEVEL SECURITY;

-- Service role only; append-only (INSERT + SELECT, never UPDATE/DELETE).
REVOKE ALL ON TABLE ads.audit_log FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT ON TABLE ads.audit_log TO service_role;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'ads' AND tablename = 'audit_log'
      AND policyname = 'audit_log_service_role_insert'
  ) THEN
    CREATE POLICY audit_log_service_role_insert
      ON ads.audit_log
      FOR INSERT
      TO service_role
      WITH CHECK (true);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'ads' AND tablename = 'audit_log'
      AND policyname = 'audit_log_service_role_select'
  ) THEN
    CREATE POLICY audit_log_service_role_select
      ON ads.audit_log
      FOR SELECT
      TO service_role
      USING (true);
  END IF;
END
$$;
