-- migrate:up

-- ============================================================================
-- Разнасяне (docs/phase4-plan.md step 6, ADR-0027). A statement line is posted with an
-- entry that settles open documents (their counterparty and number are on the lines of
-- the customer or supplier account, so the ledger itself shows what is still open).
--   * counterparty_id: the counterparty the confirmed match was for. Later lines from the
--     same IBAN (compared by its HMAC index) suggest the same counterparty.
--   * A match is undone by reversing its entry; only then may the line become open again.
--     The line never changes otherwise (ADR-0026).
-- ============================================================================
ALTER TABLE app.bank_transaction
  ADD COLUMN counterparty_id uuid,
  ADD CONSTRAINT bank_transaction_counterparty_fk FOREIGN KEY (office_id, company_id, counterparty_id)
    REFERENCES app.counterparty (office_id, company_id, id),
  ADD CONSTRAINT bank_transaction_counterparty_posted CHECK (counterparty_id IS NULL OR status = 'posted');
CREATE INDEX bank_transaction_iban_index_idx ON app.bank_transaction (company_id, counterparty_iban_index)
  WHERE counterparty_id IS NOT NULL;

CREATE OR REPLACE FUNCTION app.guard_bank_transaction() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, app AS $$
DECLARE
  v_locked boolean;
BEGIN
  IF TG_OP = 'INSERT' THEN
    SELECT p.locked_at IS NOT NULL INTO v_locked FROM app.period p
     WHERE p.company_id = NEW.company_id AND NEW.booking_date BETWEEN p.start_date AND p.end_date;
    IF v_locked IS NULL THEN
      RAISE EXCEPTION 'За датата % фирмата няма период.', to_char(NEW.booking_date, 'DD.MM.YYYY')
        USING ERRCODE = '23514';
    ELSIF v_locked THEN
      RAISE EXCEPTION 'Периодът на % е заключен: редът не се внася.', to_char(NEW.booking_date, 'DD.MM.YYYY')
        USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;
  IF TG_OP = 'DELETE' THEN
    IF OLD.status = 'posted' THEN
      RAISE EXCEPTION 'Осчетоводен ред от извлечение не се изтрива.' USING ERRCODE = '23514';
    END IF;
    RETURN OLD;
  END IF;
  IF (to_jsonb(NEW) - 'status' - 'entry_id' - 'counterparty_id')
     IS DISTINCT FROM (to_jsonb(OLD) - 'status' - 'entry_id' - 'counterparty_id') THEN
    RAISE EXCEPTION 'Редът от извлечението не се променя.' USING ERRCODE = '23514';
  END IF;
  -- Posting: the entry must be a posted one.
  IF OLD.status = 'open' AND NEW.status = 'posted' THEN
    IF NOT EXISTS (SELECT 1 FROM app.journal_entry WHERE id = NEW.entry_id AND status = 'posted') THEN
      RAISE EXCEPTION 'Редът се свързва само с осчетоводена статия.' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;
  -- Undoing: only after the entry has been reversed.
  IF OLD.status = 'posted' AND NEW.status = 'open' THEN
    IF NOT EXISTS (SELECT 1 FROM app.journal_entry WHERE reverses_entry_id = OLD.entry_id) THEN
      RAISE EXCEPTION 'Разнасянето се отменя само със сторно на статията.' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'Редът от извлечението не се променя.' USING ERRCODE = '23514';
END;
$$;

-- migrate:down

CREATE OR REPLACE FUNCTION app.guard_bank_transaction() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, app AS $$
DECLARE
  v_locked boolean;
BEGIN
  IF TG_OP = 'INSERT' THEN
    SELECT p.locked_at IS NOT NULL INTO v_locked FROM app.period p
     WHERE p.company_id = NEW.company_id AND NEW.booking_date BETWEEN p.start_date AND p.end_date;
    IF v_locked IS NULL THEN
      RAISE EXCEPTION 'За датата % фирмата няма период.', to_char(NEW.booking_date, 'DD.MM.YYYY')
        USING ERRCODE = '23514';
    ELSIF v_locked THEN
      RAISE EXCEPTION 'Периодът на % е заключен: редът не се внася.', to_char(NEW.booking_date, 'DD.MM.YYYY')
        USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;
  IF TG_OP = 'DELETE' THEN
    IF OLD.status = 'posted' THEN
      RAISE EXCEPTION 'Осчетоводен ред от извлечение не се изтрива.' USING ERRCODE = '23514';
    END IF;
    RETURN OLD;
  END IF;
  IF OLD.status = 'open' AND NEW.status = 'posted'
     AND (to_jsonb(NEW) - 'status' - 'entry_id') = (to_jsonb(OLD) - 'status' - 'entry_id') THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'Редът от извлечението не се променя.' USING ERRCODE = '23514';
END;
$$;

DROP INDEX app.bank_transaction_iban_index_idx;
ALTER TABLE app.bank_transaction
  DROP CONSTRAINT bank_transaction_counterparty_posted,
  DROP CONSTRAINT bank_transaction_counterparty_fk,
  DROP COLUMN counterparty_id;
