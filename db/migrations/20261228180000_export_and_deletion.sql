-- migrate:up

-- Full export and deletion of an office (ADR-0068).

-- 1. Every download of the full data. The file itself is never stored.
CREATE TABLE app.data_export (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  office_id uuid NOT NULL REFERENCES app.office (id),
  -- null: the whole office. No reference: the history outlives nothing but the office.
  company_id uuid,
  -- accounting: without payroll and personal numbers (the chief accountant).
  scope text NOT NULL CHECK (scope IN ('full', 'accounting')),
  -- The last audit row of the office when the export was asked for: a later change is not in it.
  log_id bigint NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid NOT NULL REFERENCES app.users (id),
  started_at timestamptz,
  finished_at timestamptz,
  bytes bigint,
  sha256 text CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  CHECK (scope = 'full' OR company_id IS NOT NULL),
  CHECK ((finished_at IS NULL) = (sha256 IS NULL) AND (finished_at IS NULL) = (bytes IS NULL))
);
CREATE INDEX data_export_office_idx ON app.data_export (office_id, created_at DESC);
ALTER TABLE app.data_export ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY data_export_select ON app.data_export FOR SELECT TO app_user
  USING (office_id = app.current_office_id()
         AND (app.current_office_role() = 'owner'
              OR (app.current_office_role() = 'chief_accountant' AND created_by = app.current_user_id())));
GRANT SELECT ON app.data_export TO app_user;
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON app.data_export
  FOR EACH ROW EXECUTE FUNCTION app.audit_row();

CREATE FUNCTION app.request_export(p_company_id uuid) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, app AS $$
DECLARE
  v_office uuid := app.current_office_id();
  v_role app.office_role := app.current_office_role();
  v_id uuid;
BEGIN
  IF v_role IS NULL OR v_role NOT IN ('owner', 'chief_accountant')
     OR (p_company_id IS NULL AND v_role <> 'owner')
     OR (p_company_id IS NOT NULL AND NOT (
           app.has_company_access(v_office, p_company_id)
           -- For the owner the function above does not look whose company it is.
           AND EXISTS (SELECT 1 FROM app.company WHERE office_id = v_office AND id = p_company_id))) THEN
    RAISE EXCEPTION 'Нямате право да свалите тези данни.' USING ERRCODE = '42501';
  END IF;
  INSERT INTO app.data_export (office_id, company_id, scope, log_id, created_by)
  VALUES (v_office, p_company_id, CASE WHEN v_role = 'owner' THEN 'full' ELSE 'accounting' END,
          (SELECT coalesce(max(a.id), 0) FROM app.audit_log a WHERE a.office_id = v_office),
          app.current_user_id())
  RETURNING id INTO v_id;
  RETURN v_id;
END
$$;

-- Once, by the same person and within ten minutes of giving the password.
CREATE FUNCTION app.start_export(p_id uuid) RETURNS app.data_export
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, app AS $$
DECLARE
  v app.data_export;
BEGIN
  UPDATE app.data_export e SET started_at = now()
   WHERE e.id = p_id AND e.office_id = app.current_office_id() AND e.created_by = app.current_user_id()
     AND e.started_at IS NULL AND e.created_at > now() - interval '10 minutes'
     -- The rights as they are now.
     AND (app.current_office_role() = 'owner'
          OR (app.current_office_role() = 'chief_accountant' AND e.scope = 'accounting'
              AND app.has_company_access(e.office_id, e.company_id)))
  RETURNING * INTO v;
  IF v.id IS NULL THEN
    RAISE EXCEPTION 'Връзката за сваляне вече не важи. Поискайте експорта отново.' USING ERRCODE = '42501';
  END IF;
  RETURN v;
END
$$;

CREATE FUNCTION app.finish_export(p_id uuid, p_bytes bigint, p_sha256 text) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, app AS $$
  UPDATE app.data_export SET finished_at = now(), bytes = p_bytes, sha256 = p_sha256
   WHERE id = p_id AND office_id = app.current_office_id() AND created_by = app.current_user_id()
     AND started_at IS NOT NULL AND finished_at IS NULL
$$;

-- 2. The request to delete an office: 90 days read-only, then the background process deletes it.
CREATE TABLE app.office_deletion (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  office_id uuid NOT NULL REFERENCES app.office (id),
  export_id uuid NOT NULL REFERENCES app.data_export (id),
  requested_at timestamptz NOT NULL DEFAULT now(),
  requested_by uuid NOT NULL REFERENCES app.users (id),
  delete_on date NOT NULL,
  cancelled_at timestamptz,
  cancelled_by uuid REFERENCES app.users (id),
  purge_started_at timestamptz,
  CHECK ((cancelled_at IS NULL) = (cancelled_by IS NULL)),
  CHECK (cancelled_at IS NULL OR purge_started_at IS NULL)
);
CREATE UNIQUE INDEX office_deletion_active ON app.office_deletion (office_id) WHERE cancelled_at IS NULL;
ALTER TABLE app.office_deletion ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
-- Everyone in the office sees why it is read-only.
CREATE POLICY office_deletion_select ON app.office_deletion FOR SELECT TO app_user
  USING (office_id = app.current_office_id() AND app.current_office_role() IS NOT NULL);
GRANT SELECT ON app.office_deletion TO app_user;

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
  -- An office waiting for its deletion is read-only, whoever writes (ADR-0068). This trigger is on
  -- every table with data of an office, so no screen or job can go around it.
  IF v_office IS NOT NULL AND TG_TABLE_NAME NOT IN ('data_export', 'office_deletion', 'saft_file_log')
     AND EXISTS (SELECT 1 FROM app.office_deletion d WHERE d.office_id = v_office AND d.cancelled_at IS NULL) THEN
    RAISE EXCEPTION 'Кантората е само за четене, защото е поискано изтриването ѝ.' USING ERRCODE = '42501';
  END IF;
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

CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON app.office_deletion
  FOR EACH ROW EXECUTE FUNCTION app.audit_row();

CREATE FUNCTION app.request_office_deletion() RETURNS date
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, app AS $$
DECLARE
  v_office uuid := app.current_office_id();
  v_export app.data_export;
  v_on date := (now() AT TIME ZONE 'Europe/Sofia')::date + 90;
BEGIN
  IF app.current_office_role() IS DISTINCT FROM 'owner' THEN
    RAISE EXCEPTION 'Само собственикът може да поиска изтриване на кантората.' USING ERRCODE = '42501';
  END IF;
  -- The lock of the audit trigger: changes under way finish first and are seen below.
  PERFORM pg_advisory_xact_lock(hashtextextended(v_office::text, 0));
  IF EXISTS (SELECT 1 FROM app.office_deletion WHERE office_id = v_office AND cancelled_at IS NULL) THEN
    RAISE EXCEPTION 'Изтриването вече е поискано.' USING ERRCODE = '23514';
  END IF;
  SELECT * INTO v_export FROM app.data_export
   WHERE office_id = v_office AND company_id IS NULL AND finished_at IS NOT NULL
   ORDER BY log_id DESC LIMIT 1;
  IF v_export.id IS NULL THEN
    RAISE EXCEPTION 'Първо свалете пълния експорт на кантората.' USING ERRCODE = '23514';
  END IF;
  IF EXISTS (SELECT 1 FROM app.audit_log WHERE office_id = v_office AND id > v_export.log_id
              AND table_name NOT IN ('data_export', 'office_deletion', 'saft_file_log')) THEN
    RAISE EXCEPTION 'След последния експорт има промени. Свалете пълния експорт на кантората отново.'
      USING ERRCODE = '23514';
  END IF;
  INSERT INTO app.office_deletion (office_id, export_id, requested_by, delete_on)
  VALUES (v_office, v_export.id, app.current_user_id(), v_on);
  RETURN v_on;
END
$$;

CREATE FUNCTION app.cancel_office_deletion() RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, app AS $$
BEGIN
  IF app.current_office_role() IS DISTINCT FROM 'owner' THEN
    RAISE EXCEPTION 'Само собственикът може да откаже изтриването.' USING ERRCODE = '42501';
  END IF;
  UPDATE app.office_deletion SET cancelled_at = now(), cancelled_by = app.current_user_id()
   WHERE office_id = app.current_office_id() AND cancelled_at IS NULL AND purge_started_at IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Няма искане за изтриване, което може да се откаже.' USING ERRCODE = '23514';
  END IF;
END
$$;

-- 3. What remains of a deleted office: that it was deleted, no name and no data.
CREATE TABLE app.purged_office (
  office_id uuid PRIMARY KEY,
  requested_at timestamptz NOT NULL,
  purged_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE app.purged_office ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY purged_office_select ON app.purged_office FOR SELECT TO worker_service USING (true);
GRANT SELECT ON app.purged_office TO worker_service;

CREATE FUNCTION app.offices_to_purge() RETURNS SETOF uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, app AS $$
  SELECT office_id FROM app.office_deletion
   WHERE cancelled_at IS NULL AND delete_on <= (now() AT TIME ZONE 'Europe/Sofia')::date
   ORDER BY delete_on, office_id
$$;

-- One company per call, then the office itself; true when nothing is left. The guards against
-- deleting posted entries and the audit log are off only inside this transaction, whose lock
-- keeps every other writer out of these tables meanwhile. Foreign keys stay on.
CREATE FUNCTION app.purge_office_step(p_office_id uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, app SET lock_timeout = '15s' AS $$
DECLARE
  v_deletion app.office_deletion;
  v_company uuid;
  v_kept text[] := ARRAY['audit_log', 'data_export', 'office_deletion'];
  v_left name[];
  v_order name[] := '{}';
  v_free name[];
  t name;
BEGIN
  IF row_security_active('app.company') THEN
    RAISE EXCEPTION 'The owner of app.purge_office_step must bypass row level security.';
  END IF;
  SELECT * INTO v_deletion FROM app.office_deletion
   WHERE office_id = p_office_id AND cancelled_at IS NULL FOR UPDATE;
  IF v_deletion.id IS NULL OR v_deletion.delete_on > (now() AT TIME ZONE 'Europe/Sofia')::date THEN
    RAISE EXCEPTION 'The office is not due for deletion.';
  END IF;
  SELECT id INTO v_company FROM app.company WHERE office_id = p_office_id ORDER BY id LIMIT 1;

  -- Every table with a column for the office (or, for one company, the company); a new table is
  -- included by itself. Children before parents, by the foreign keys.
  SELECT array_agg(c.relname) INTO v_left FROM pg_class c
   WHERE c.relnamespace = 'app'::regnamespace AND c.relkind = 'r' AND c.relname <> 'purged_office'
     AND CASE WHEN v_company IS NULL THEN c.relname = 'office' OR EXISTS (
           SELECT 1 FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attname = 'office_id' AND NOT a.attisdropped)
         ELSE c.relname = 'company' OR (c.relname <> ALL (v_kept) AND EXISTS (
           SELECT 1 FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attname = 'company_id' AND NOT a.attisdropped))
         END;
  WHILE cardinality(v_left) > 0 LOOP
    SELECT array_agg(x ORDER BY x) INTO v_free FROM unnest(v_left) x
     WHERE NOT EXISTS (
       SELECT 1 FROM pg_constraint k JOIN pg_class child ON child.oid = k.conrelid
        WHERE k.contype = 'f' AND k.confrelid = ('app.' || quote_ident(x))::regclass
          AND child.relname <> x AND child.relname = ANY (v_left));
    IF v_free IS NULL THEN
      RAISE EXCEPTION 'The tables % refer to each other in a circle.', v_left;
    END IF;
    v_order := v_order || v_free;
    SELECT coalesce(array_agg(x), '{}') INTO v_left FROM unnest(v_left) x WHERE x <> ALL (v_free);
  END LOOP;

  FOREACH t IN ARRAY v_order || ARRAY['office_deletion'::name] LOOP
    EXECUTE format('ALTER TABLE app.%I DISABLE TRIGGER USER', t);
  END LOOP;
  UPDATE app.office_deletion SET purge_started_at = coalesce(purge_started_at, now()) WHERE id = v_deletion.id;
  FOREACH t IN ARRAY v_order LOOP
    IF v_company IS NULL THEN
      EXECUTE format('DELETE FROM app.%I WHERE %I = $1', t, CASE WHEN t = 'office' THEN 'id' ELSE 'office_id' END)
        USING p_office_id;
    ELSE
      EXECUTE format('DELETE FROM app.%I WHERE %I = $1 AND office_id = $2', t,
                     CASE WHEN t = 'company' THEN 'id' ELSE 'company_id' END)
        USING v_company, p_office_id;
    END IF;
  END LOOP;
  FOREACH t IN ARRAY v_order || ARRAY['office_deletion'::name] LOOP
    EXECUTE format('ALTER TABLE app.%I ENABLE TRIGGER USER', t);
  END LOOP;

  IF v_company IS NOT NULL THEN
    RETURN false;
  END IF;
  INSERT INTO app.purged_office (office_id, requested_at) VALUES (p_office_id, v_deletion.requested_at);
  RETURN true;
END
$$;

-- 4. The accounts of the people stay (they are theirs, not the office's), so someone whose office
-- was deleted must be able to begin a new one: what counts is the membership.
CREATE OR REPLACE FUNCTION app.register_office(p_office_name text) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, app AS $$
DECLARE
  v_user uuid := app.current_user_id();
  v_email text;
  v_name text;
  v_office uuid;
BEGIN
  SELECT u.email, u.name INTO v_email, v_name FROM auth."user" u WHERE u.id = v_user;
  IF v_email IS NULL THEN
    RAISE EXCEPTION 'Непознат потребител.' USING ERRCODE = '42501';
  END IF;
  IF EXISTS (SELECT 1 FROM app.office_membership WHERE user_id = v_user) THEN
    RAISE EXCEPTION 'Потребителят вече е свързан с кантора.' USING ERRCODE = '42501';
  END IF;
  IF p_office_name IS NULL OR length(trim(p_office_name)) = 0 THEN
    RAISE EXCEPTION 'Въведете име на кантората.' USING ERRCODE = '22023';
  END IF;

  INSERT INTO app.users (id, email, full_name) VALUES (v_user, v_email, v_name)
  ON CONFLICT (id) DO NOTHING;
  INSERT INTO app.office (name) VALUES (trim(p_office_name)) RETURNING id INTO v_office;
  INSERT INTO app.office_membership (office_id, user_id, role) VALUES (v_office, v_user, 'owner');
  RETURN v_office;
END
$$;

REVOKE ALL ON FUNCTION app.request_export(uuid), app.start_export(uuid),
  app.finish_export(uuid, bigint, text), app.request_office_deletion(), app.cancel_office_deletion(),
  app.offices_to_purge(), app.purge_office_step(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.request_export(uuid), app.start_export(uuid),
  app.finish_export(uuid, bigint, text), app.request_office_deletion(), app.cancel_office_deletion()
  TO app_user;
GRANT EXECUTE ON FUNCTION app.offices_to_purge(), app.purge_office_step(uuid) TO worker_service;

-- migrate:down

CREATE OR REPLACE FUNCTION app.register_office(p_office_name text) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, app AS $$
DECLARE
  v_user uuid := app.current_user_id();
  v_email text;
  v_name text;
  v_office uuid;
BEGIN
  SELECT u.email, u.name INTO v_email, v_name FROM auth."user" u WHERE u.id = v_user;
  IF v_email IS NULL THEN
    RAISE EXCEPTION 'Непознат потребител.' USING ERRCODE = '42501';
  END IF;
  IF EXISTS (SELECT 1 FROM app.users WHERE id = v_user) THEN
    RAISE EXCEPTION 'Потребителят вече е свързан с кантора.' USING ERRCODE = '42501';
  END IF;
  IF p_office_name IS NULL OR length(trim(p_office_name)) = 0 THEN
    RAISE EXCEPTION 'Въведете име на кантората.' USING ERRCODE = '22023';
  END IF;

  INSERT INTO app.users (id, email, full_name) VALUES (v_user, v_email, v_name);
  INSERT INTO app.office (name) VALUES (trim(p_office_name)) RETURNING id INTO v_office;
  INSERT INTO app.office_membership (office_id, user_id, role) VALUES (v_office, v_user, 'owner');
  RETURN v_office;
END
$$;

DROP FUNCTION app.purge_office_step(uuid);
DROP FUNCTION app.offices_to_purge();
DROP TABLE app.purged_office;
DROP FUNCTION app.cancel_office_deletion();
DROP FUNCTION app.request_office_deletion();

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

DROP TABLE app.office_deletion;
DROP FUNCTION app.finish_export(uuid, bigint, text);
DROP FUNCTION app.start_export(uuid);
DROP FUNCTION app.request_export(uuid);
DROP TABLE app.data_export;
