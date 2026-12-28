-- migrate:up
-- Load test (ADR-0070): the number of a new entry was found by reading every entry of the company
-- for the year, so posting got slower with every entry.

CREATE INDEX journal_entry_company_period_number_idx
  ON app.journal_entry (company_id, period_id, number);
DROP INDEX app.journal_entry_company_period_idx;

-- „Одитен журнал“ of one company: without it the old records of a company were found by reading
-- the log of the whole office backwards (3 s with 4.7 million records, 19 s the first time).
CREATE INDEX audit_log_company_idx ON app.audit_log (company_id, id);

CREATE OR REPLACE FUNCTION app.guard_journal_entry()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'app'
AS $function$
DECLARE
  p app.period%ROWTYPE;
BEGIN
  IF TG_OP IN ('UPDATE', 'DELETE') AND app.period_is_locked(OLD.period_id) THEN
    RAISE EXCEPTION 'Периодът е заключен: статията не може да се променя или изтрива.'
      USING ERRCODE = '23514';
  END IF;
  IF TG_OP = 'DELETE' THEN
    IF OLD.status = 'posted' THEN
      RAISE EXCEPTION 'Осчетоводена статия не се изтрива. Използвайте сторно.' USING ERRCODE = '23514';
    END IF;
    RETURN OLD;
  END IF;

  IF app.period_is_locked(NEW.period_id) THEN
    RAISE EXCEPTION 'Периодът е заключен: в него не могат да се добавят статии.' USING ERRCODE = '23514';
  END IF;
  SELECT * INTO p FROM app.period WHERE id = NEW.period_id;
  IF NEW.entry_date < p.start_date OR NEW.entry_date > p.end_date THEN
    RAISE EXCEPTION 'Датата % е извън периода (% – %).',
      to_char(NEW.entry_date, 'DD.MM.YYYY'), to_char(p.start_date, 'DD.MM.YYYY'),
      to_char(p.end_date, 'DD.MM.YYYY') USING ERRCODE = '23514';
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'draft' THEN
      RAISE EXCEPTION 'Статия се създава като чернова и се осчетоводява след въвеждане на редовете.'
        USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;

  -- UPDATE
  IF OLD.status = 'posted' THEN
    RAISE EXCEPTION 'Осчетоводена статия не се променя. Използвайте сторно.' USING ERRCODE = '23514';
  END IF;
  IF NEW.status = 'posted' THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('journal-number:' || NEW.company_id::text, 0));
    -- The last number of each month from the index, not every entry of the year (ADR-0070).
    SELECT coalesce(max(m.number), 0) + 1 INTO NEW.number
      FROM app.period ep
      CROSS JOIN LATERAL (
        SELECT e.number FROM app.journal_entry e
         WHERE e.company_id = NEW.company_id AND e.period_id = ep.id AND e.number IS NOT NULL
         ORDER BY e.number DESC LIMIT 1) m
     WHERE ep.fiscal_year_id = p.fiscal_year_id;
    NEW.posted_at := now();
    NEW.posted_by := app.current_user_id();
  END IF;
  RETURN NEW;
END
$function$;

-- Posts drafts one after the other, so their numbers follow the order given: an import sends 500
-- entries at once. With the rights of the caller: row level security and every trigger apply.
CREATE FUNCTION app.post_entries(p_ids uuid[]) RETURNS void
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, app AS $$
DECLARE
  v_id uuid;
BEGIN
  FOREACH v_id IN ARRAY p_ids LOOP
    UPDATE app.journal_entry SET status = 'posted' WHERE id = v_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Статията не е намерена.' USING ERRCODE = '42501';
    END IF;
  END LOOP;
END
$$;
REVOKE ALL ON FUNCTION app.post_entries(uuid[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.post_entries(uuid[]) TO app_user;

-- migrate:down
DROP FUNCTION app.post_entries(uuid[]);

CREATE OR REPLACE FUNCTION app.guard_journal_entry()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'app'
AS $function$
DECLARE
  p app.period%ROWTYPE;
BEGIN
  IF TG_OP IN ('UPDATE', 'DELETE') AND app.period_is_locked(OLD.period_id) THEN
    RAISE EXCEPTION 'Периодът е заключен: статията не може да се променя или изтрива.'
      USING ERRCODE = '23514';
  END IF;
  IF TG_OP = 'DELETE' THEN
    IF OLD.status = 'posted' THEN
      RAISE EXCEPTION 'Осчетоводена статия не се изтрива. Използвайте сторно.' USING ERRCODE = '23514';
    END IF;
    RETURN OLD;
  END IF;

  IF app.period_is_locked(NEW.period_id) THEN
    RAISE EXCEPTION 'Периодът е заключен: в него не могат да се добавят статии.' USING ERRCODE = '23514';
  END IF;
  SELECT * INTO p FROM app.period WHERE id = NEW.period_id;
  IF NEW.entry_date < p.start_date OR NEW.entry_date > p.end_date THEN
    RAISE EXCEPTION 'Датата % е извън периода (% – %).',
      to_char(NEW.entry_date, 'DD.MM.YYYY'), to_char(p.start_date, 'DD.MM.YYYY'),
      to_char(p.end_date, 'DD.MM.YYYY') USING ERRCODE = '23514';
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'draft' THEN
      RAISE EXCEPTION 'Статия се създава като чернова и се осчетоводява след въвеждане на редовете.'
        USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;

  -- UPDATE
  IF OLD.status = 'posted' THEN
    RAISE EXCEPTION 'Осчетоводена статия не се променя. Използвайте сторно.' USING ERRCODE = '23514';
  END IF;
  IF NEW.status = 'posted' THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('journal-number:' || NEW.company_id::text, 0));
    SELECT coalesce(max(e.number), 0) + 1 INTO NEW.number
      FROM app.journal_entry e JOIN app.period ep ON ep.id = e.period_id
     WHERE e.company_id = NEW.company_id AND ep.fiscal_year_id = p.fiscal_year_id;
    NEW.posted_at := now();
    NEW.posted_by := app.current_user_id();
  END IF;
  RETURN NEW;
END
$function$;

DROP INDEX app.audit_log_company_idx;
CREATE INDEX journal_entry_company_period_idx ON app.journal_entry (company_id, period_id);
DROP INDEX app.journal_entry_company_period_number_idx;
