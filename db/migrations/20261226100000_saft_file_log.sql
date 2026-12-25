-- migrate:up

-- ============================================================================
-- History of the SAF-T files (phase 8 step 9, ADR-0061): one row per file downloaded or
-- checked, with what identifies it (kind, period, schema version, name, size, SHA-256),
-- whether every month of its period was locked, the findings of the check, who and when.
-- The file itself is not kept: the hash proves which file was given. Append-only.
-- ============================================================================
CREATE TABLE app.saft_file_log (
  office_id      uuid NOT NULL,
  company_id     uuid NOT NULL,
  id             uuid NOT NULL DEFAULT gen_random_uuid(),
  action         text NOT NULL CHECK (action IN ('download', 'check')),
  kind           text NOT NULL CHECK (kind IN ('monthly', 'annual', 'ondemand')),
  period_from    date NOT NULL,
  period_to      date NOT NULL,
  version        text NOT NULL REFERENCES app.saft_nomenclature_set (version),
  file_name      text NOT NULL CHECK (file_name ~ '^[0-9]{9,13}_[0-9_]+\.xml$'),
  bytes          bigint NOT NULL CHECK (bytes > 0),
  sha256         text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  period_locked  boolean NOT NULL,
  -- Number of findings of the check (XSD + business rules); NULL for a download.
  findings       integer CHECK (findings >= 0),
  created_by     uuid NOT NULL REFERENCES app.users (id),
  created_at     timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (id),
  FOREIGN KEY (office_id, company_id) REFERENCES app.company (office_id, id) ON DELETE RESTRICT,
  CHECK (period_from <= period_to),
  CHECK ((action = 'check') = (findings IS NOT NULL))
);
CREATE INDEX saft_file_log_company_idx ON app.saft_file_log (company_id, created_at DESC);

ALTER TABLE app.saft_file_log ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY saft_file_log_select ON app.saft_file_log FOR SELECT TO app_user
  USING (office_id = (SELECT app.current_office_id()) AND company_id = (SELECT app.current_company_id())
         AND (SELECT app.has_company_access(app.current_office_id(), app.current_company_id()))
         AND (SELECT app.can_view_accounting()));
-- Whoever may download the file (accounting view) leaves a row, under their own name.
CREATE POLICY saft_file_log_insert ON app.saft_file_log FOR INSERT TO app_user
  WITH CHECK (office_id = (SELECT app.current_office_id()) AND company_id = (SELECT app.current_company_id())
              AND (SELECT app.has_company_access(app.current_office_id(), app.current_company_id()))
              AND (SELECT app.can_view_accounting())
              AND created_by = (SELECT app.current_user_id()));
-- Append-only: no UPDATE or DELETE for the application.
GRANT SELECT, INSERT ON app.saft_file_log TO app_user;

CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON app.saft_file_log
  FOR EACH ROW EXECUTE FUNCTION app.audit_row();

-- migrate:down

DROP TABLE app.saft_file_log;
