-- migrate:up

-- The nightly check of the audit log and the background process (ADR-0067, ADR-0006, ADR-0008).

-- 1. The hash also covers the time and the IP address, and every field has its own place
--    (concat_ws skipped empty ones). Rows written before stay as they are, with the old formula.
CREATE FUNCTION app.audit_hash(l app.audit_log) RETURNS bytea
LANGUAGE sql STABLE SET search_path = pg_catalog, app AS $$
  SELECT sha256(coalesce(l.prev_hash, ''::bytea) || convert_to(jsonb_build_array(
    2, extract(epoch FROM l.at), l.office_id, l.company_id, l.user_id, l.actor, host(l.ip),
    l.table_name, l.row_pk, l.action, l.old_values, l.new_values)::text, 'UTF8'))
$$;
CREATE FUNCTION app.audit_hash_v1(l app.audit_log) RETURNS bytea
LANGUAGE sql STABLE SET search_path = pg_catalog, app AS $$
  SELECT sha256(coalesce(l.prev_hash, ''::bytea) || convert_to(
    concat_ws('|', l.office_id, l.company_id, l.user_id, l.actor, l.table_name, l.row_pk::text,
              l.action, l.old_values::text, l.new_values::text), 'UTF8'))
$$;
REVOKE ALL ON FUNCTION app.audit_hash(app.audit_log), app.audit_hash_v1(app.audit_log) FROM PUBLIC;

CREATE OR REPLACE FUNCTION app.audit_row() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, app AS $$
DECLARE
  v_old jsonb := CASE WHEN TG_OP IN ('UPDATE', 'DELETE') THEN to_jsonb(OLD) END;
  v_new jsonb := CASE WHEN TG_OP IN ('INSERT', 'UPDATE') THEN to_jsonb(NEW) END;
  v_row jsonb := coalesce(v_new, v_old);
  v_office uuid;
  v_company uuid;
  v_user uuid := app.current_user_id();
  v_system text := nullif(current_setting('app.system_actor', true), '');
  v_actor text;
  v_pk jsonb;
  v_log app.audit_log;
  v_changed_old jsonb;
  v_changed_new jsonb;
  k text;
BEGIN
  IF v_user IS NULL AND v_system IS NULL THEN
    RAISE EXCEPTION 'Промяна без известен потребител или системна задача не е разрешена (одитен журнал).'
      USING ERRCODE = '42501';
  END IF;
  v_actor := CASE WHEN v_user IS NOT NULL THEN 'user' ELSE 'system:' || v_system END;

  -- office/company id: the table's own columns, or the row id for app.office itself.
  v_office := CASE WHEN TG_TABLE_NAME = 'office' THEN (v_row->>'id')::uuid
                   ELSE (v_row->>'office_id')::uuid END;
  v_company := CASE WHEN TG_TABLE_NAME = 'company' THEN (v_row->>'id')::uuid
                    ELSE (v_row->>'company_id')::uuid END;

  v_pk := CASE
    WHEN v_row ? 'id' THEN jsonb_build_object('id', v_row->'id')
    ELSE jsonb_strip_nulls(jsonb_build_object(
      'office_id', v_row->'office_id', 'user_id', v_row->'user_id', 'company_id', v_row->'company_id'))
  END;

  -- Store only changed fields on UPDATE.
  IF TG_OP = 'UPDATE' THEN
    v_changed_old := '{}'::jsonb; v_changed_new := '{}'::jsonb;
    FOR k IN SELECT jsonb_object_keys(v_new) LOOP
      IF v_new->k IS DISTINCT FROM v_old->k THEN
        v_changed_old := v_changed_old || jsonb_build_object(k, v_old->k);
        v_changed_new := v_changed_new || jsonb_build_object(k, v_new->k);
      END IF;
    END LOOP;
    IF v_changed_new = '{}'::jsonb THEN
      RETURN NULL; -- no-op update, nothing to log
    END IF;
    v_old := v_changed_old; v_new := v_changed_new;
  END IF;

  -- Serialize per office so the hash chain has no forks.
  PERFORM pg_advisory_xact_lock(hashtextextended(coalesce(v_office::text, 'global'), 0));
  -- Two branches: `IS NOT DISTINCT FROM` cannot use the index and would read the log backwards.
  IF v_office IS NULL THEN
    SELECT a.hash INTO v_log.prev_hash FROM app.audit_log a
     WHERE a.office_id IS NULL ORDER BY a.id DESC LIMIT 1;
  ELSE
    SELECT a.hash INTO v_log.prev_hash FROM app.audit_log a
     WHERE a.office_id = v_office ORDER BY a.id DESC LIMIT 1;
  END IF;

  v_log.office_id := v_office;
  v_log.company_id := v_company;
  v_log.user_id := v_user;
  v_log.actor := v_actor;
  v_log.ip := app.current_ip();
  v_log.at := clock_timestamp();
  v_log.table_name := TG_TABLE_NAME;
  v_log.row_pk := v_pk;
  v_log.action := TG_OP;
  v_log.old_values := v_old;
  v_log.new_values := v_new;

  INSERT INTO app.audit_log (office_id, company_id, user_id, actor, ip, at, table_name, row_pk,
                             action, old_values, new_values, prev_hash, hash)
  VALUES (v_log.office_id, v_log.company_id, v_log.user_id, v_log.actor, v_log.ip, v_log.at,
          v_log.table_name, v_log.row_pk, v_log.action, v_log.old_values, v_log.new_values,
          v_log.prev_hash, app.audit_hash(v_log));
  RETURN NULL;
END
$$;

-- 2. Reads one chain from its first row. `anchor_hash`: the hash now stored at the row that was
--    last at an earlier check; every row before it is covered by that hash.
CREATE FUNCTION app.scan_audit_chain(
  p_office_id uuid, p_anchor_id bigint,
  OUT broken_id bigint, OUT row_count bigint, OUT head_id bigint, OUT head_hash bytea,
  OUT anchor_hash bytea)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app AS $$
DECLARE
  r app.audit_log;
  v_new_formula boolean := false;
BEGIN
  -- Under row level security the function would see nothing and call it intact.
  IF row_security_active('app.audit_log') THEN
    RAISE EXCEPTION 'The owner of app.scan_audit_chain must bypass row level security.';
  END IF;
  row_count := 0;
  FOR r IN EXECUTE 'SELECT * FROM app.audit_log WHERE office_id '
    || CASE WHEN p_office_id IS NULL THEN 'IS NULL' ELSE '= $1' END || ' ORDER BY id'
    USING p_office_id
  LOOP
    IF r.prev_hash IS DISTINCT FROM head_hash THEN
      broken_id := r.id;
      RETURN;
    END IF;
    IF r.hash = app.audit_hash(r) THEN
      v_new_formula := true;
    ELSIF v_new_formula OR r.hash <> app.audit_hash_v1(r) THEN
      broken_id := r.id;
      RETURN;
    END IF;
    row_count := row_count + 1;
    head_id := r.id;
    head_hash := r.hash;
    IF r.id = p_anchor_id THEN
      anchor_hash := r.hash;
    END IF;
  END LOOP;
END
$$;
REVOKE ALL ON FUNCTION app.scan_audit_chain(uuid, bigint) FROM PUBLIC;

CREATE OR REPLACE FUNCTION app.verify_audit_chain(p_office_id uuid) RETURNS bigint
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, app AS $$
  SELECT broken_id FROM app.scan_audit_chain(p_office_id, NULL)
$$;

-- 3. The results. office_id is null for the chain of records of no office (users, parameters).
CREATE TABLE app.audit_check (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  office_id uuid,
  checked_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  -- ok; changed: a row does not match its hash or the row before it;
  -- missing: rows that an earlier check saw are gone, or were all written anew.
  result text NOT NULL CHECK (result IN ('ok', 'changed', 'missing')),
  row_count bigint NOT NULL,
  head_id bigint,
  head_hash bytea,
  broken_id bigint,
  CONSTRAINT audit_check_broken CHECK ((result = 'changed') = (broken_id IS NOT NULL))
);
CREATE INDEX audit_check_office_idx ON app.audit_check (office_id, id);
ALTER TABLE app.audit_check ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY audit_check_select ON app.audit_check FOR SELECT TO app_user
  USING (office_id = app.current_office_id() AND app.current_office_role() = 'owner');
GRANT SELECT ON app.audit_check TO app_user;
CREATE TRIGGER audit_check_no_update_delete BEFORE UPDATE OR DELETE ON app.audit_check
  FOR EACH ROW EXECUTE FUNCTION app.audit_log_immutable();
CREATE TRIGGER audit_check_no_truncate BEFORE TRUNCATE ON app.audit_check
  FOR EACH STATEMENT EXECUTE FUNCTION app.audit_log_immutable();

-- Compares with the last check that found nothing wrong, so a problem is reported every night
-- until someone deals with it.
CREATE FUNCTION app.check_audit_chain(p_office_id uuid) RETURNS app.audit_check
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, app AS $$
DECLARE
  v_last app.audit_check;
  s record;
  v_out app.audit_check;
BEGIN
  IF p_office_id IS NULL THEN
    SELECT * INTO v_last FROM app.audit_check
     WHERE office_id IS NULL AND result = 'ok' ORDER BY id DESC LIMIT 1;
  ELSE
    SELECT * INTO v_last FROM app.audit_check
     WHERE office_id = p_office_id AND result = 'ok' ORDER BY id DESC LIMIT 1;
  END IF;
  SELECT * INTO s FROM app.scan_audit_chain(p_office_id, v_last.head_id);
  INSERT INTO app.audit_check (office_id, result, row_count, head_id, head_hash, broken_id)
  VALUES (p_office_id,
          CASE WHEN s.broken_id IS NOT NULL THEN 'changed'
               WHEN s.anchor_hash IS DISTINCT FROM v_last.head_hash THEN 'missing'
               ELSE 'ok' END,
          s.row_count, s.head_id, s.head_hash, s.broken_id)
  RETURNING * INTO v_out;
  RETURN v_out;
END
$$;

-- Every chain to check, with the time of its last check.
CREATE FUNCTION app.audit_chains() RETURNS TABLE (office_id uuid, checked_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, app AS $$
  SELECT x.office_id, (SELECT max(c.checked_at) FROM app.audit_check c
                       WHERE c.office_id IS NOT DISTINCT FROM x.office_id)
  FROM (SELECT o.id AS office_id FROM app.office o
        UNION SELECT c.office_id FROM app.audit_check c
        UNION SELECT NULL) x
$$;

-- 4. The role of the background process: its own queue and these two functions, no table of
--    the application. Work for an office goes through the application's role and withTenant.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'worker_service') THEN
    CREATE ROLE worker_service NOLOGIN NOBYPASSRLS;
  END IF;
END
$$;
CREATE SCHEMA pgboss;
REVOKE ALL ON SCHEMA pgboss FROM PUBLIC;
GRANT USAGE, CREATE ON SCHEMA pgboss TO worker_service;
GRANT USAGE ON SCHEMA app TO worker_service;
REVOKE ALL ON FUNCTION app.check_audit_chain(uuid), app.audit_chains() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.check_audit_chain(uuid), app.audit_chains() TO worker_service;

-- migrate:down

-- Rows written with the new hash stay in the log; the old check calls them changed. Checks
-- after a rollback therefore need this migration applied again.
DROP SCHEMA pgboss CASCADE;
DROP FUNCTION app.audit_chains();
DROP FUNCTION app.check_audit_chain(uuid);
DROP TABLE app.audit_check;
REVOKE USAGE ON SCHEMA app FROM worker_service;
DO $$
BEGIN
  DROP ROLE worker_service;
EXCEPTION WHEN dependent_objects_still_exist THEN
  RAISE NOTICE 'worker_service still has dependencies; not dropped';
END
$$;

CREATE OR REPLACE FUNCTION app.audit_row() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, app AS $$
DECLARE
  v_old jsonb := CASE WHEN TG_OP IN ('UPDATE', 'DELETE') THEN to_jsonb(OLD) END;
  v_new jsonb := CASE WHEN TG_OP IN ('INSERT', 'UPDATE') THEN to_jsonb(NEW) END;
  v_row jsonb := coalesce(v_new, v_old);
  v_office uuid;
  v_company uuid;
  v_user uuid := app.current_user_id();
  v_system text := nullif(current_setting('app.system_actor', true), '');
  v_actor text;
  v_pk jsonb;
  v_prev bytea;
  v_changed_old jsonb;
  v_changed_new jsonb;
  k text;
BEGIN
  IF v_user IS NULL AND v_system IS NULL THEN
    RAISE EXCEPTION 'Промяна без известен потребител или системна задача не е разрешена (одитен журнал).'
      USING ERRCODE = '42501';
  END IF;
  v_actor := CASE WHEN v_user IS NOT NULL THEN 'user' ELSE 'system:' || v_system END;

  -- office/company id: the table's own columns, or the row id for app.office itself.
  v_office := CASE WHEN TG_TABLE_NAME = 'office' THEN (v_row->>'id')::uuid
                   ELSE (v_row->>'office_id')::uuid END;
  v_company := CASE WHEN TG_TABLE_NAME = 'company' THEN (v_row->>'id')::uuid
                    ELSE (v_row->>'company_id')::uuid END;

  v_pk := CASE
    WHEN v_row ? 'id' THEN jsonb_build_object('id', v_row->'id')
    ELSE jsonb_strip_nulls(jsonb_build_object(
      'office_id', v_row->'office_id', 'user_id', v_row->'user_id', 'company_id', v_row->'company_id'))
  END;

  -- Store only changed fields on UPDATE.
  IF TG_OP = 'UPDATE' THEN
    v_changed_old := '{}'::jsonb; v_changed_new := '{}'::jsonb;
    FOR k IN SELECT jsonb_object_keys(v_new) LOOP
      IF v_new->k IS DISTINCT FROM v_old->k THEN
        v_changed_old := v_changed_old || jsonb_build_object(k, v_old->k);
        v_changed_new := v_changed_new || jsonb_build_object(k, v_new->k);
      END IF;
    END LOOP;
    IF v_changed_new = '{}'::jsonb THEN
      RETURN NULL; -- no-op update, nothing to log
    END IF;
    v_old := v_changed_old; v_new := v_changed_new;
  END IF;

  -- Serialize per office so the hash chain has no forks.
  PERFORM pg_advisory_xact_lock(hashtextextended(coalesce(v_office::text, 'global'), 0));
  SELECT a.hash INTO v_prev FROM app.audit_log a
   WHERE a.office_id IS NOT DISTINCT FROM v_office ORDER BY a.id DESC LIMIT 1;

  INSERT INTO app.audit_log (office_id, company_id, user_id, actor, ip, table_name, row_pk,
                             action, old_values, new_values, prev_hash, hash)
  VALUES (v_office, v_company, v_user, v_actor, app.current_ip(), TG_TABLE_NAME, v_pk,
          TG_OP, v_old, v_new, v_prev,
          sha256(coalesce(v_prev, ''::bytea) || convert_to(
            concat_ws('|', v_office, v_company, v_user, v_actor, TG_TABLE_NAME, v_pk::text,
                      TG_OP, v_old::text, v_new::text), 'UTF8')));
  RETURN NULL;
END
$$;

CREATE OR REPLACE FUNCTION app.verify_audit_chain(p_office_id uuid) RETURNS bigint
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app AS $$
DECLARE
  r record;
  v_prev bytea := NULL;
BEGIN
  FOR r IN SELECT * FROM app.audit_log WHERE office_id IS NOT DISTINCT FROM p_office_id ORDER BY id LOOP
    IF r.prev_hash IS DISTINCT FROM v_prev OR r.hash <> sha256(coalesce(v_prev, ''::bytea) || convert_to(
         concat_ws('|', r.office_id, r.company_id, r.user_id, r.actor, r.table_name, r.row_pk::text,
                   r.action, r.old_values::text, r.new_values::text), 'UTF8')) THEN
      RETURN r.id;
    END IF;
    v_prev := r.hash;
  END LOOP;
  RETURN NULL;
END
$$;

DROP FUNCTION app.scan_audit_chain(uuid, bigint);
DROP FUNCTION app.audit_hash(app.audit_log);
DROP FUNCTION app.audit_hash_v1(app.audit_log);
