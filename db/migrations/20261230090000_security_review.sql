-- migrate:up
-- Security review against OWASP ASVS 5.0 level 2 (ADR-0071).

-- 1. Sign-ins and changes of the protection of an account. Not in app.audit_log: that chain is held
-- by whoever writes in the office, and a long import would stop people from signing in.
CREATE TABLE auth.event (
  id      bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  at      timestamptz NOT NULL DEFAULT clock_timestamp(),
  user_id uuid NOT NULL,
  kind    text NOT NULL CHECK (kind IN (
    'password_ok', 'sign_in', 'password_wrong', 'code_wrong', 'too_many', 'sign_out',
    'password_changed', 'password_reset', 'two_factor_enabled', 'two_factor_replaced',
    'session_ended', 'sessions_ended', 'sessions_ended_by_owner')),
  method  text CHECK (method IN ('totp', 'backup_code', 'email_link')),
  ip      inet,
  device  text CHECK (length(device) <= 60)
);
CREATE INDEX event_user_idx ON auth.event (user_id, id);
REVOKE ALL ON auth.event FROM auth_service;
GRANT INSERT ON auth.event TO auth_service;

CREATE FUNCTION auth.event_immutable() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  RAISE EXCEPTION 'Събитията по входа не се променят.' USING ERRCODE = '42501';
END
$$;
-- Deleting stays possible for the owner of the table only: the term for keeping them is set in the
-- legal texts (phase 9, step 13).
CREATE TRIGGER event_no_update BEFORE UPDATE ON auth.event
  FOR EACH ROW EXECUTE FUNCTION auth.event_immutable();

-- 2. Attempts counted for every process together: wrong passwords, used codes, mails, files.
CREATE TABLE auth.attempt (
  key        text PRIMARY KEY,
  count      integer NOT NULL,
  window_end timestamptz NOT NULL
);
CREATE INDEX attempt_window_idx ON auth.attempt (window_end);
GRANT SELECT, INSERT, UPDATE, DELETE ON auth.attempt TO auth_service;

-- 3. A new phone: the old codes work until the new application has given a right code.
CREATE TABLE auth.pending_two_factor (
  user_id      uuid PRIMARY KEY REFERENCES auth."user" (id) ON DELETE CASCADE,
  secret       text NOT NULL,
  backup_codes text NOT NULL,
  expires_at   timestamptz NOT NULL
);
GRANT SELECT, INSERT, UPDATE, DELETE ON auth.pending_two_factor TO auth_service;

-- 4. No session lives longer than 24 hours, however it is used.
CREATE FUNCTION auth.limit_session() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  NEW."expiresAt" := least(NEW."expiresAt", NEW."createdAt" + interval '24 hours');
  RETURN NEW;
END
$$;
CREATE TRIGGER session_limit BEFORE INSERT OR UPDATE ON auth.session
  FOR EACH ROW EXECUTE FUNCTION auth.limit_session();
UPDATE auth.session SET "expiresAt" = "expiresAt";

-- 5. The events a person may see: their own, and for the owner of the office those of its members.
CREATE FUNCTION app.sign_in_events(p_user uuid, p_before bigint, p_limit integer)
RETURNS TABLE (id bigint, at timestamptz, user_id uuid, full_name text, kind text, method text, ip text, device text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, app AS $$
  SELECT e.id, e.at, e.user_id, u.name, e.kind, e.method, host(e.ip), e.device
    FROM auth.event e JOIN auth."user" u ON u.id = e.user_id
   WHERE (p_user IS NULL OR e.user_id = p_user)
     AND (p_before IS NULL OR e.id < p_before)
     AND (e.user_id = app.current_user_id()
          OR (app.current_office_role() = 'owner'
              AND e.user_id IN (SELECT m.user_id FROM app.office_membership m
                                 WHERE m.office_id = app.current_office_id())))
   ORDER BY e.id DESC
   LIMIT least(greatest(p_limit, 1), 200)
$$;

-- 6. The owner ends the sessions of a member (a lost laptop); someone removed is signed out.
CREATE FUNCTION app.end_member_sessions(p_user uuid) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, app AS $$
DECLARE
  n integer;
BEGIN
  IF app.current_office_role() IS DISTINCT FROM 'owner'
     OR NOT EXISTS (SELECT 1 FROM app.office_membership m
                     WHERE m.office_id = app.current_office_id() AND m.user_id = p_user) THEN
    RAISE EXCEPTION 'Само собственикът на кантората прекратява сесиите на членовете ѝ.' USING ERRCODE = '42501';
  END IF;
  DELETE FROM auth.session s WHERE s."userId" = p_user;
  GET DIAGNOSTICS n = ROW_COUNT;
  INSERT INTO auth.event (user_id, kind) VALUES (p_user, 'sessions_ended_by_owner');
  RETURN n;
END
$$;

CREATE FUNCTION app.end_sessions_of_removed() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, app AS $$
BEGIN
  DELETE FROM auth.session s WHERE s."userId" = OLD.user_id;
  RETURN NULL;
END
$$;
CREATE TRIGGER end_sessions AFTER DELETE ON app.office_membership
  FOR EACH ROW EXECUTE FUNCTION app.end_sessions_of_removed();

REVOKE ALL ON FUNCTION app.sign_in_events(uuid, bigint, integer), app.end_member_sessions(uuid),
  app.end_sessions_of_removed(), auth.event_immutable(), auth.limit_session() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.sign_in_events(uuid, bigint, integer), app.end_member_sessions(uuid) TO app_user;
GRANT EXECUTE ON FUNCTION auth.event_immutable(), auth.limit_session() TO auth_service;

-- migrate:down
DROP TRIGGER end_sessions ON app.office_membership;
DROP FUNCTION app.end_sessions_of_removed();
DROP FUNCTION app.end_member_sessions(uuid);
DROP FUNCTION app.sign_in_events(uuid, bigint, integer);
DROP TRIGGER session_limit ON auth.session;
DROP FUNCTION auth.limit_session();
DROP TABLE auth.pending_two_factor;
DROP TABLE auth.attempt;
DROP TABLE auth.event;
DROP FUNCTION auth.event_immutable();
