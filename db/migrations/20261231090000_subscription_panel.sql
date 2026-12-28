-- migrate:up
-- Subscriptions, the panel for us and the lost phone (ADR-0072).

-- 1. The state of a subscription. `until` is the last paid day; 14 more days everything works with
-- a warning, then the office is read-only. NULL: no term.
CREATE FUNCTION app.subscription_state(p_status text, p_until date) RETURNS text
LANGUAGE sql STABLE SET search_path = pg_catalog AS $$
  SELECT CASE
    WHEN p_status IN ('suspended', 'cancelled') THEN 'read_only'
    WHEN p_until IS NULL OR (now() AT TIME ZONE 'Europe/Sofia')::date <= p_until THEN 'ok'
    WHEN (now() AT TIME ZONE 'Europe/Sofia')::date <= p_until + 14 THEN 'grace'
    ELSE 'read_only' END
$$;
-- A new office has 30 days to try. Offices from before keep having no term.
ALTER TABLE app.office ALTER COLUMN subscription_until
  SET DEFAULT ((now() AT TIME ZONE 'Europe/Sofia')::date + 30);
-- The owner may rename the office, never extend it.
REVOKE UPDATE ON app.office FROM app_user;
GRANT UPDATE (name, eik) ON app.office TO app_user;

-- 2. What was paid, written by hand after the bank transfer. The owner of the office sees it.
CREATE TABLE app.subscription_payment (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  office_id uuid NOT NULL REFERENCES app.office (id),
  paid_on date NOT NULL,
  amount numeric(12, 2) NOT NULL CHECK (amount > 0),
  currency text NOT NULL DEFAULT 'EUR' CHECK (currency = 'EUR'),
  paid_until date NOT NULL,
  note text NOT NULL DEFAULT '' CHECK (length(note) <= 200),
  created_at timestamptz NOT NULL DEFAULT now(),
  annulled_at timestamptz,
  annul_reason text CHECK (length(trim(annul_reason)) BETWEEN 1 AND 200),
  CHECK ((annulled_at IS NULL) = (annul_reason IS NULL))
);
CREATE INDEX subscription_payment_office_idx ON app.subscription_payment (office_id, created_at DESC);
ALTER TABLE app.subscription_payment ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY subscription_payment_select ON app.subscription_payment FOR SELECT TO app_user
  USING (office_id = app.current_office_id() AND app.current_office_role() = 'owner');
GRANT SELECT ON app.subscription_payment TO app_user;
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON app.subscription_payment
  FOR EACH ROW EXECUTE FUNCTION app.audit_row();

-- 3. Read-only when the subscription is over: the same single place as for a deletion.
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
  -- An office waiting for its deletion, or whose subscription is over, is read-only, whoever writes
  -- (ADR-0068, ADR-0072). This trigger is on every table with data of an office, so no screen or
  -- job can go around it.
  IF v_office IS NOT NULL AND TG_TABLE_NAME NOT IN ('data_export', 'office_deletion', 'saft_file_log') THEN
    IF EXISTS (SELECT 1 FROM app.office_deletion d WHERE d.office_id = v_office AND d.cancelled_at IS NULL) THEN
      RAISE EXCEPTION 'Кантората е само за четене, защото е поискано изтриването ѝ.' USING ERRCODE = '42501';
    END IF;
    -- We change the subscription itself; access may always be taken away from a person.
    IF NOT (v_user IS NULL AND v_system = 'support' AND TG_TABLE_NAME IN ('office', 'subscription_payment'))
       AND NOT (TG_OP = 'DELETE' AND TG_TABLE_NAME IN ('office_membership', 'company_access'))
       AND NOT (TG_TABLE_NAME = 'invitation' AND TG_OP = 'UPDATE' AND v_row->>'revoked_at' IS NOT NULL)
       AND EXISTS (SELECT 1 FROM app.office o WHERE o.id = v_office
                    AND app.subscription_state(o.subscription_status, o.subscription_until) = 'read_only') THEN
      RAISE EXCEPTION 'Кантората е само за четене, защото абонаментът ѝ е изтекъл или спрян.' USING ERRCODE = '42501';
    END IF;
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

-- 4. Us: accounts of our own, never members of an office. Added only with scripts/panel-operator.mjs.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'panel_service') THEN
    CREATE ROLE panel_service NOLOGIN NOBYPASSRLS;
  END IF;
END
$$;
GRANT USAGE ON SCHEMA app TO panel_service;

CREATE TABLE app.panel_operator (
  user_id uuid PRIMARY KEY,
  added_at timestamptz NOT NULL DEFAULT now()
);
-- Everything done in the panel, append-only. `about_office` and not `office_id`: the row outlives a
-- deleted office, with its number only.
CREATE TABLE app.panel_log (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  at timestamptz NOT NULL DEFAULT clock_timestamp(),
  operator_id uuid,
  action text NOT NULL CHECK (action IN ('operator_added', 'operator_removed', 'term', 'suspended',
    'resumed', 'payment', 'payment_annulled', 'two_factor_reset')),
  about_office uuid,
  details jsonb NOT NULL DEFAULT '{}',
  ip inet
);
CREATE INDEX panel_log_office_idx ON app.panel_log (about_office, id);
ALTER TABLE app.panel_operator ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
ALTER TABLE app.panel_log ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
-- Read through the functions below only.
CREATE POLICY panel_operator_none ON app.panel_operator FOR SELECT TO panel_service USING (false);
CREATE POLICY panel_log_none ON app.panel_log FOR SELECT TO panel_service USING (false);
CREATE TRIGGER no_change BEFORE UPDATE OR DELETE ON app.panel_log
  FOR EACH ROW EXECUTE FUNCTION app.audit_log_immutable();
CREATE TRIGGER no_truncate BEFORE TRUNCATE ON app.panel_log
  FOR EACH STATEMENT EXECUTE FUNCTION app.audit_log_immutable();

CREATE FUNCTION app.panel_operator_change() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, app AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('operator:' || NEW.user_id, 0));
    IF EXISTS (SELECT 1 FROM app.office_membership m WHERE m.user_id = NEW.user_id) THEN
      RAISE EXCEPTION 'Член на кантора не може да е служебен профил.' USING ERRCODE = '23514';
    END IF;
  END IF;
  INSERT INTO app.panel_log (operator_id, action)
  VALUES (CASE WHEN TG_OP = 'INSERT' THEN NEW.user_id ELSE OLD.user_id END,
          CASE WHEN TG_OP = 'INSERT' THEN 'operator_added' ELSE 'operator_removed' END);
  RETURN NULL;
END
$$;
CREATE TRIGGER change AFTER INSERT OR DELETE ON app.panel_operator
  FOR EACH ROW EXECUTE FUNCTION app.panel_operator_change();

CREATE FUNCTION app.no_operator_in_office() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, app AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('operator:' || NEW.user_id, 0));
  IF EXISTS (SELECT 1 FROM app.panel_operator p WHERE p.user_id = NEW.user_id) THEN
    RAISE EXCEPTION 'Служебен профил не може да членува в кантора.' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER no_operator BEFORE INSERT OR UPDATE OF user_id ON app.office_membership
  FOR EACH ROW EXECUTE FUNCTION app.no_operator_in_office();

-- 5. The lost phone. The password goes away together with the codes: the person comes back through
-- the link in their own e-mail, so neither who resets nor who knows the old password gets in.
CREATE FUNCTION app.clear_two_factor(p_user uuid, p_kind text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, app AS $$
BEGIN
  DELETE FROM auth."twoFactor" WHERE "userId" = p_user;
  DELETE FROM auth.pending_two_factor WHERE user_id = p_user;
  DELETE FROM auth.verification WHERE value = p_user::text;
  UPDATE auth."user" SET "twoFactorEnabled" = false, "updatedAt" = now() WHERE id = p_user;
  UPDATE auth.account SET password = NULL, "updatedAt" = now()
   WHERE "userId" = p_user AND "providerId" = 'credential';
  DELETE FROM auth.session WHERE "userId" = p_user;
  INSERT INTO auth.event (user_id, kind) VALUES (p_user, p_kind);
END
$$;

CREATE FUNCTION app.reset_member_two_factor(p_user uuid)
RETURNS TABLE (name text, email text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, app AS $$
BEGIN
  IF app.current_office_role() IS DISTINCT FROM 'owner'
     OR NOT EXISTS (SELECT 1 FROM app.office_membership m
                     WHERE m.office_id = app.current_office_id() AND m.user_id = p_user) THEN
    RAISE EXCEPTION 'Само собственикът на кантората нулира защитата на членовете ѝ.' USING ERRCODE = '42501';
  END IF;
  IF p_user = app.current_user_id() THEN
    RAISE EXCEPTION 'Своята защита сменяте от „Профил“.' USING ERRCODE = '42501';
  END IF;
  -- Another office must not lose its protection by the decision of this one.
  IF EXISTS (SELECT 1 FROM app.office_membership m
              WHERE m.user_id = p_user AND m.office_id <> app.current_office_id()) THEN
    RAISE EXCEPTION 'Този човек работи и в друга кантора. Защитата му нулира поддръжката, след проверка на самоличността.'
      USING ERRCODE = '42501';
  END IF;
  PERFORM app.clear_two_factor(p_user, 'two_factor_reset_by_owner');
  RETURN QUERY SELECT u.name, u.email FROM auth."user" u WHERE u.id = p_user;
END
$$;

ALTER TABLE auth.event DROP CONSTRAINT event_kind_check;
ALTER TABLE auth.event ADD CONSTRAINT event_kind_check CHECK (kind IN (
  'password_ok', 'sign_in', 'password_wrong', 'code_wrong', 'too_many', 'sign_out',
  'password_changed', 'password_reset', 'two_factor_enabled', 'two_factor_replaced',
  'session_ended', 'sessions_ended', 'sessions_ended_by_owner',
  'two_factor_reset_by_owner', 'two_factor_reset_by_support'));

-- 6. What the panel can do. Its role has these functions and no table: name, counts and
-- subscription of an office, nothing of its accounting (decision 4).
CREATE FUNCTION app.is_panel_operator() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, app AS $$
  SELECT EXISTS (SELECT 1 FROM app.panel_operator WHERE user_id = app.current_user_id())
$$;

-- Checks the operator, locks the office and writes the log; afterwards the changes of this
-- transaction are made by „support“ in the log of the office.
CREATE FUNCTION app.panel_begin(p_office uuid, p_action text, p_details jsonb) RETURNS app.office
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, app AS $$
DECLARE
  v_office app.office;
BEGIN
  IF NOT app.is_panel_operator() THEN
    RAISE EXCEPTION 'Нямате достъп до панела.' USING ERRCODE = '42501';
  END IF;
  -- The order of the audit trigger: first its lock, then the row.
  PERFORM pg_advisory_xact_lock(hashtextextended(p_office::text, 0));
  SELECT * INTO v_office FROM app.office WHERE id = p_office FOR UPDATE;
  IF v_office.id IS NULL THEN
    RAISE EXCEPTION 'Няма такава кантора.' USING ERRCODE = '23514';
  END IF;
  INSERT INTO app.panel_log (operator_id, action, about_office, details, ip)
  VALUES (app.current_user_id(), p_action, p_office,
          jsonb_build_object('until_before', v_office.subscription_until,
                             'status_before', v_office.subscription_status) || p_details,
          app.current_ip());
  PERFORM set_config('app.user_id', '', true), set_config('app.system_actor', 'support', true);
  RETURN v_office;
END
$$;

CREATE FUNCTION app.panel_offices(p_office uuid DEFAULT NULL)
RETURNS TABLE (id uuid, name text, created_on date, companies integer, members integer,
  status text, until date, state text, read_only_from date, delete_on date, last_paid_on date)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, app AS $$
  SELECT o.id, o.name, (o.created_at AT TIME ZONE 'Europe/Sofia')::date,
         (SELECT count(*)::int FROM app.company c WHERE c.office_id = o.id),
         (SELECT count(*)::int FROM app.office_membership m WHERE m.office_id = o.id),
         o.subscription_status, o.subscription_until,
         app.subscription_state(o.subscription_status, o.subscription_until),
         o.subscription_until + 15,
         (SELECT d.delete_on FROM app.office_deletion d WHERE d.office_id = o.id AND d.cancelled_at IS NULL),
         (SELECT max(p.paid_on) FROM app.subscription_payment p WHERE p.office_id = o.id AND p.annulled_at IS NULL)
    FROM app.office o
   WHERE app.is_panel_operator() AND (p_office IS NULL OR o.id = p_office)
   ORDER BY o.name, o.id
$$;

CREATE FUNCTION app.panel_payments(p_office uuid)
RETURNS TABLE (id uuid, paid_on date, amount numeric, paid_until date, note text, annul_reason text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, app AS $$
  SELECT p.id, p.paid_on, p.amount, p.paid_until, p.note, p.annul_reason
    FROM app.subscription_payment p
   WHERE app.is_panel_operator() AND p.office_id = p_office
   ORDER BY p.created_at DESC, p.id
$$;

CREATE FUNCTION app.panel_history(p_office uuid, p_before bigint, p_limit integer)
RETURNS TABLE (id bigint, at timestamptz, operator text, action text, office_id uuid, office text, details jsonb, ip text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, app AS $$
  SELECT l.id, l.at, u.name, l.action, l.about_office, o.name, l.details, host(l.ip)
    FROM app.panel_log l
    LEFT JOIN auth."user" u ON u.id = l.operator_id
    LEFT JOIN app.office o ON o.id = l.about_office
   WHERE app.is_panel_operator() AND (p_office IS NULL OR l.about_office = p_office)
     AND (p_before IS NULL OR l.id < p_before)
   ORDER BY l.id DESC
   LIMIT least(greatest(p_limit, 1), 200)
$$;

CREATE FUNCTION app.panel_set_term(p_office uuid, p_until date, p_reason text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, app AS $$
BEGIN
  IF p_until IS NULL OR length(trim(coalesce(p_reason, ''))) = 0 THEN
    RAISE EXCEPTION 'Въведете срок и причина.' USING ERRCODE = '23514';
  END IF;
  PERFORM app.panel_begin(p_office, 'term', jsonb_build_object('until', p_until, 'reason', trim(p_reason)));
  UPDATE app.office SET subscription_until = p_until WHERE id = p_office;
END
$$;

CREATE FUNCTION app.panel_suspend(p_office uuid, p_suspend boolean, p_reason text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, app AS $$
DECLARE
  v_office app.office;
BEGIN
  IF length(trim(coalesce(p_reason, ''))) = 0 THEN
    RAISE EXCEPTION 'Въведете причина.' USING ERRCODE = '23514';
  END IF;
  v_office := app.panel_begin(p_office, CASE WHEN p_suspend THEN 'suspended' ELSE 'resumed' END,
                              jsonb_build_object('reason', trim(p_reason)));
  IF (v_office.subscription_status = 'suspended') = p_suspend THEN
    RAISE EXCEPTION 'Състоянието вече е такова. Презаредете страницата.' USING ERRCODE = '23514';
  END IF;
  UPDATE app.office SET subscription_status = CASE
      WHEN p_suspend THEN 'suspended'
      WHEN EXISTS (SELECT 1 FROM app.subscription_payment p
                    WHERE p.office_id = p_office AND p.annulled_at IS NULL) THEN 'active'
      ELSE 'trial' END
   WHERE id = p_office;
END
$$;

CREATE FUNCTION app.panel_record_payment(p_office uuid, p_paid_on date, p_amount numeric, p_until date, p_note text)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, app AS $$
DECLARE
  v_office app.office;
BEGIN
  IF p_paid_on IS NULL OR p_amount IS NULL OR p_until IS NULL THEN
    RAISE EXCEPTION 'Въведете дата, сума и срок.' USING ERRCODE = '23514';
  END IF;
  IF p_paid_on > (now() AT TIME ZONE 'Europe/Sofia')::date THEN
    RAISE EXCEPTION 'Датата на плащането е в бъдещето.' USING ERRCODE = '23514';
  END IF;
  IF p_amount <= 0 THEN
    RAISE EXCEPTION 'Сумата трябва да е по-голяма от нула.' USING ERRCODE = '23514';
  END IF;
  v_office := app.panel_begin(p_office, 'payment', jsonb_build_object(
    'paid_on', p_paid_on, 'amount', p_amount::text, 'until', p_until));
  IF p_until <= v_office.subscription_until THEN
    RAISE EXCEPTION 'Новият срок трябва да е след сегашния.' USING ERRCODE = '23514';
  END IF;
  INSERT INTO app.subscription_payment (office_id, paid_on, amount, paid_until, note)
  VALUES (p_office, p_paid_on, p_amount, p_until, trim(coalesce(p_note, '')));
  -- A stopped office is not started again by a payment: that is a decision of its own.
  UPDATE app.office SET subscription_until = p_until,
         subscription_status = CASE WHEN subscription_status = 'suspended' THEN 'suspended' ELSE 'active' END
   WHERE id = p_office;
END
$$;

CREATE FUNCTION app.panel_annul_payment(p_office uuid, p_payment uuid, p_reason text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, app AS $$
BEGIN
  IF length(trim(coalesce(p_reason, ''))) = 0 THEN
    RAISE EXCEPTION 'Въведете причина.' USING ERRCODE = '23514';
  END IF;
  PERFORM app.panel_begin(p_office, 'payment_annulled',
                          jsonb_build_object('payment', p_payment, 'reason', trim(p_reason)));
  UPDATE app.subscription_payment SET annulled_at = now(), annul_reason = trim(p_reason)
   WHERE id = p_payment AND office_id = p_office AND annulled_at IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Няма такова плащане или вече е анулирано.' USING ERRCODE = '23514';
  END IF;
END
$$;

-- For an owner, and for someone who works in more than one office; the rest are reset by their owner.
-- The operator types the e-mail the person gave: the panel never shows one.
CREATE FUNCTION app.panel_reset_two_factor(p_office uuid, p_email text, p_checked text)
RETURNS TABLE (name text, email text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, app AS $$
DECLARE
  v_user uuid;
  v_role app.office_role;
BEGIN
  IF length(trim(coalesce(p_checked, ''))) = 0 THEN
    RAISE EXCEPTION 'Опишете как е проверена самоличността.' USING ERRCODE = '23514';
  END IF;
  SELECT m.user_id, m.role INTO v_user, v_role
    FROM app.office_membership m JOIN auth."user" u ON u.id = m.user_id
   WHERE app.is_panel_operator() AND m.office_id = p_office AND lower(u.email) = lower(trim(p_email));
  PERFORM app.panel_begin(p_office, 'two_factor_reset',
                          jsonb_build_object('user', v_user, 'checked', trim(p_checked)));
  IF v_user IS NULL THEN
    RAISE EXCEPTION 'В тази кантора няма човек с такъв имейл.' USING ERRCODE = '23514';
  END IF;
  IF v_role <> 'owner' AND NOT EXISTS (
       SELECT 1 FROM app.office_membership m WHERE m.user_id = v_user AND m.office_id <> p_office) THEN
    RAISE EXCEPTION 'Защитата на този човек нулира собственикът на кантората му, от „Екип“.' USING ERRCODE = '23514';
  END IF;
  PERFORM app.clear_two_factor(v_user, 'two_factor_reset_by_support');
  RETURN QUERY SELECT u.name, u.email FROM auth."user" u WHERE u.id = v_user;
END
$$;

REVOKE ALL ON FUNCTION app.subscription_state(text, date), app.panel_operator_change(),
  app.no_operator_in_office(), app.clear_two_factor(uuid, text), app.reset_member_two_factor(uuid),
  app.is_panel_operator(), app.panel_begin(uuid, text, jsonb), app.panel_offices(uuid),
  app.panel_payments(uuid), app.panel_history(uuid, bigint, integer),
  app.panel_set_term(uuid, date, text), app.panel_suspend(uuid, boolean, text),
  app.panel_record_payment(uuid, date, numeric, date, text), app.panel_annul_payment(uuid, uuid, text),
  app.panel_reset_two_factor(uuid, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.subscription_state(text, date), app.reset_member_two_factor(uuid) TO app_user;
GRANT EXECUTE ON FUNCTION app.is_panel_operator(), app.panel_offices(uuid),
  app.panel_payments(uuid), app.panel_history(uuid, bigint, integer),
  app.panel_set_term(uuid, date, text), app.panel_suspend(uuid, boolean, text),
  app.panel_record_payment(uuid, date, numeric, date, text), app.panel_annul_payment(uuid, uuid, text),
  app.panel_reset_two_factor(uuid, text, text) TO panel_service;

-- 7. These functions were left open to every role, as PostgreSQL does by itself; now there is a role
-- that must not have them. (Functions of triggers cannot be called, so they stay as they are.)
REVOKE EXECUTE ON FUNCTION
  app.add_fiscal_year(p_year integer),
  app.can_edit_payroll(),
  app.can_manage_chart(),
  app.can_post_accounting(),
  app.can_view_accounting(),
  app.can_view_payroll(),
  app.current_company_id(),
  app.current_ip(),
  app.current_office_id(),
  app.current_office_role(),
  app.current_user_id(),
  app.depreciation_run_is_live(p_entry_id uuid),
  app.fixed_asset_accrued_until(p_asset_id uuid),
  app.fixed_asset_disposed_on(p_asset_id uuid),
  app.has_company_access(p_office_id uuid, p_company_id uuid),
  app.legal_numeric(p_key text, p_on date),
  app.payroll_month_locked(p_company uuid, p_year integer, p_month integer),
  app.period_is_locked(p_period_id uuid),
  app.reverse_entry(p_entry_id uuid, p_date date, p_description text),
  app.saft_nomenclature_digest(p_version text),
  app.saft_version_on(p_on date),
  app.shares_current_office(p_user_id uuid),
  app.stock_later_issue(p_company uuid, p_items uuid[], p_date date, p_number integer, p_exclude uuid),
  app.stock_period_problem(p_company uuid, p_date date),
  app.tax_return_is_live(r app.tax_return),
  app.tax_return_later(p_company uuid, p_year integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION
  app.add_fiscal_year(p_year integer),
  app.can_edit_payroll(),
  app.can_manage_chart(),
  app.can_post_accounting(),
  app.can_view_accounting(),
  app.can_view_payroll(),
  app.current_company_id(),
  app.current_ip(),
  app.current_office_id(),
  app.current_office_role(),
  app.current_user_id(),
  app.depreciation_run_is_live(p_entry_id uuid),
  app.fixed_asset_accrued_until(p_asset_id uuid),
  app.fixed_asset_disposed_on(p_asset_id uuid),
  app.has_company_access(p_office_id uuid, p_company_id uuid),
  app.legal_numeric(p_key text, p_on date),
  app.payroll_month_locked(p_company uuid, p_year integer, p_month integer),
  app.period_is_locked(p_period_id uuid),
  app.reverse_entry(p_entry_id uuid, p_date date, p_description text),
  app.saft_nomenclature_digest(p_version text),
  app.saft_version_on(p_on date),
  app.shares_current_office(p_user_id uuid),
  app.stock_later_issue(p_company uuid, p_items uuid[], p_date date, p_number integer, p_exclude uuid),
  app.stock_period_problem(p_company uuid, p_date date),
  app.tax_return_is_live(r app.tax_return),
  app.tax_return_later(p_company uuid, p_year integer) TO app_user;

-- migrate:down
REVOKE EXECUTE ON FUNCTION
  app.add_fiscal_year(p_year integer),
  app.can_edit_payroll(),
  app.can_manage_chart(),
  app.can_post_accounting(),
  app.can_view_accounting(),
  app.can_view_payroll(),
  app.current_company_id(),
  app.current_ip(),
  app.current_office_id(),
  app.current_office_role(),
  app.current_user_id(),
  app.depreciation_run_is_live(p_entry_id uuid),
  app.fixed_asset_accrued_until(p_asset_id uuid),
  app.fixed_asset_disposed_on(p_asset_id uuid),
  app.has_company_access(p_office_id uuid, p_company_id uuid),
  app.legal_numeric(p_key text, p_on date),
  app.payroll_month_locked(p_company uuid, p_year integer, p_month integer),
  app.period_is_locked(p_period_id uuid),
  app.reverse_entry(p_entry_id uuid, p_date date, p_description text),
  app.saft_nomenclature_digest(p_version text),
  app.saft_version_on(p_on date),
  app.shares_current_office(p_user_id uuid),
  app.stock_later_issue(p_company uuid, p_items uuid[], p_date date, p_number integer, p_exclude uuid),
  app.stock_period_problem(p_company uuid, p_date date),
  app.tax_return_is_live(r app.tax_return),
  app.tax_return_later(p_company uuid, p_year integer) FROM app_user;
GRANT EXECUTE ON FUNCTION
  app.add_fiscal_year(p_year integer),
  app.can_edit_payroll(),
  app.can_manage_chart(),
  app.can_post_accounting(),
  app.can_view_accounting(),
  app.can_view_payroll(),
  app.current_company_id(),
  app.current_ip(),
  app.current_office_id(),
  app.current_office_role(),
  app.current_user_id(),
  app.depreciation_run_is_live(p_entry_id uuid),
  app.fixed_asset_accrued_until(p_asset_id uuid),
  app.fixed_asset_disposed_on(p_asset_id uuid),
  app.has_company_access(p_office_id uuid, p_company_id uuid),
  app.legal_numeric(p_key text, p_on date),
  app.payroll_month_locked(p_company uuid, p_year integer, p_month integer),
  app.period_is_locked(p_period_id uuid),
  app.reverse_entry(p_entry_id uuid, p_date date, p_description text),
  app.saft_nomenclature_digest(p_version text),
  app.saft_version_on(p_on date),
  app.shares_current_office(p_user_id uuid),
  app.stock_later_issue(p_company uuid, p_items uuid[], p_date date, p_number integer, p_exclude uuid),
  app.stock_period_problem(p_company uuid, p_date date),
  app.tax_return_is_live(r app.tax_return),
  app.tax_return_later(p_company uuid, p_year integer) TO PUBLIC;
ALTER TABLE auth.event DROP CONSTRAINT event_kind_check;
-- Rows of the two new kinds stay as they are: the log is not rewritten.
ALTER TABLE auth.event ADD CONSTRAINT event_kind_check CHECK (kind IN (
  'password_ok', 'sign_in', 'password_wrong', 'code_wrong', 'too_many', 'sign_out',
  'password_changed', 'password_reset', 'two_factor_enabled', 'two_factor_replaced',
  'session_ended', 'sessions_ended', 'sessions_ended_by_owner')) NOT VALID;
DROP FUNCTION app.panel_reset_two_factor(uuid, text, text);
DROP FUNCTION app.panel_annul_payment(uuid, uuid, text);
DROP FUNCTION app.panel_record_payment(uuid, date, numeric, date, text);
DROP FUNCTION app.panel_suspend(uuid, boolean, text);
DROP FUNCTION app.panel_set_term(uuid, date, text);
DROP FUNCTION app.panel_history(uuid, bigint, integer);
DROP FUNCTION app.panel_payments(uuid);
DROP FUNCTION app.panel_offices(uuid);
DROP FUNCTION app.panel_begin(uuid, text, jsonb);
DROP FUNCTION app.is_panel_operator();
DROP FUNCTION app.reset_member_two_factor(uuid);
DROP FUNCTION app.clear_two_factor(uuid, text);
DROP TRIGGER no_operator ON app.office_membership;
DROP FUNCTION app.no_operator_in_office();
DROP TABLE app.panel_operator;
DROP FUNCTION app.panel_operator_change();
DROP TABLE app.panel_log;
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
DROP TABLE app.subscription_payment;
REVOKE UPDATE (name, eik) ON app.office FROM app_user;
GRANT UPDATE ON app.office TO app_user;
ALTER TABLE app.office ALTER COLUMN subscription_until DROP DEFAULT;
DROP FUNCTION app.subscription_state(text, date);
REVOKE USAGE ON SCHEMA app FROM panel_service;
DO $$
BEGIN
  DROP ROLE panel_service;
EXCEPTION WHEN dependent_objects_still_exist THEN
  RAISE NOTICE 'panel_service still has dependencies; not dropped';
END
$$;
