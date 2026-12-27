-- migrate:up

-- ============================================================================
-- Protocols by чл. 117 ЗДДС (docs/phase9-plan.md step 1, ADR-0064): the company charges
-- itself the VAT of an acquisition from another member state, of services received from a
-- supplier not established here, and of supplies by чл. 163а. Texts: docs/legal/vat.
--   * One document (vat_document, kind 'protocol'), recorded in BOTH ledgers.
--   * The database numbers it: rising, without gaps or repeats (ППЗДДС чл. 80, ал. 2).
--   * The database computes when the tax is chargeable (чл. 63, чл. 25, ал. 6) and the month
--     it is due for (чл. 86, ал. 2; ППЗДДС чл. 81, ал. 5).
--   * A wrong protocol is annulled, never edited (чл. 117а): vat_protocol_annulment.
-- ============================================================================

DO $$
BEGIN
  PERFORM set_config('app.system_actor', 'migration:vat-protocols', true);
  INSERT INTO app.legal_parameter (key, value_numeric, valid_from, valid_to, source_url, source_ref, verified_at)
  VALUES
    ('vat_protocol_issue_days', 15, DATE '2007-12-19', NULL,
     'https://lex.bg/laws/ldoc/2135533201',
     'ЗДДС, чл. 117, ал. 3 и ал. 5 (изм. ДВ бр. 108 от 2007 г., в сила от 19.12.2007 г.); docs/legal/vat/ZDDS-lex-bg-2026-11-27.txt',
     DATE '2026-11-27'),
    ('vat_acquisition_chargeable_day', 15, DATE '2007-01-01', NULL,
     'https://lex.bg/laws/ldoc/2135533201',
     'ЗДДС, чл. 63, ал. 3: изискуем на 15-ия ден на месеца след данъчното събитие; docs/legal/vat/ZDDS-lex-bg-2026-11-27.txt',
     DATE '2026-11-27'),
    -- 1 = in force. After valid_to the seller charges the VAT again.
    ('vat_reverse_charge_annex2_part2', 1, DATE '2014-01-01', DATE '2026-12-31',
     'https://lex.bg/laws/ldoc/2135533201',
     'ЗДДС, приложение № 2, част втора и § 9 от ПЗР към ДВ бр. 98 от 2013 г.: прилага се до 31.12.2026 г.; docs/legal/vat/ZDDS-lex-bg-2026-11-27.txt',
     DATE '2026-11-27');
END
$$;

-- The next protocol number of the company. A company that comes from another program sets
-- its first number once, before its first protocol here.
ALTER TABLE app.vat_setting
  ADD COLUMN next_protocol_number bigint NOT NULL DEFAULT 1
    CHECK (next_protocol_number BETWEEN 1 AND 9999999999);

ALTER TABLE app.vat_document
  ADD COLUMN charge_basis text CHECK (charge_basis IN (
    'acquisition',            -- ВОП, чл. 84
    'acquisition_exempt',     -- освободено ВОП, чл. 65 (no tax: чл. 86, ал. 3)
    'foreign_supplier',       -- чл. 82, ал. 2
    'annex2_part1',           -- чл. 163а, приложение № 2, част първа
    'annex2_part2')),         -- чл. 163а, приложение № 2, част втора
  ADD COLUMN charge_ground text CHECK (length(trim(charge_ground)) BETWEEN 1 AND 300),
  ADD COLUMN supplier_doc_number text CHECK (length(trim(supplier_doc_number)) BETWEEN 1 AND 50),
  ADD COLUMN supplier_doc_date date,
  -- чл. 63, ал. 5: an invoice for an advance payment does not make the tax chargeable.
  ADD COLUMN supplier_doc_advance boolean NOT NULL DEFAULT false,
  ADD COLUMN chargeable_date date,
  ADD COLUMN charge_month date,
  -- The entry of the self-charged VAT (Дт input VAT or the cost, Кт output VAT). entry_id is
  -- the supply itself (Дт the lines, Кт the supplier), without VAT.
  ADD COLUMN charge_entry_id uuid UNIQUE,
  ADD CONSTRAINT vat_document_charge_entry_fk FOREIGN KEY (office_id, company_id, charge_entry_id)
    REFERENCES app.journal_entry (office_id, company_id, id),
  DROP CONSTRAINT vat_document_kind_check,
  ADD CONSTRAINT vat_document_kind_check CHECK (kind IN (
    'invoice', 'debit_note', 'credit_note',
    'protocol',
    'protocol_decrease')),    -- чл. 117, ал. 4: the base falls or the supply is cancelled
  DROP CONSTRAINT vat_document_check1,
  ADD CONSTRAINT vat_document_related_check
    CHECK (kind IN ('invoice', 'protocol') OR related_id IS NOT NULL),
  ADD CONSTRAINT vat_document_protocol_check CHECK (
    CASE WHEN kind IN ('protocol', 'protocol_decrease')
      THEN direction = 'purchase' AND charge_basis IS NOT NULL AND charge_ground IS NOT NULL
           AND chargeable_date IS NOT NULL AND charge_month IS NOT NULL
           AND (supplier_doc_number IS NULL) = (supplier_doc_date IS NULL)
      ELSE charge_basis IS NULL AND charge_ground IS NULL AND chargeable_date IS NULL
           AND charge_month IS NULL AND charge_entry_id IS NULL
           AND supplier_doc_number IS NULL AND supplier_doc_date IS NULL
           AND NOT supplier_doc_advance
    END),
  DROP CONSTRAINT vat_document_ledger_month_check,
  -- чл. 72, ал. 1: the credit in the month it arises or one of the next 12. For a protocol the
  -- right arises when the tax is chargeable (чл. 68, ал. 2).
  ADD CONSTRAINT vat_document_ledger_month_check CHECK (
    ledger_month = date_trunc('month', ledger_month)::date
    AND CASE WHEN kind IN ('protocol', 'protocol_decrease')
      THEN ledger_month >= charge_month
           AND ledger_month <= greatest(charge_month,
                 (date_trunc('month', chargeable_date) + interval '12 months')::date)
      ELSE ledger_month >= date_trunc('month', tax_event_date)::date
           AND (direction = 'purchase' OR ledger_month = date_trunc('month', tax_event_date)::date)
           AND ledger_month <= (date_trunc('month', tax_event_date) + interval '12 months')::date
    END);

DROP INDEX app.vat_document_number_key;
CREATE UNIQUE INDEX vat_document_number_key
  ON app.vat_document (company_id, direction, counterparty_id, number)
  WHERE direction = 'purchase' AND kind NOT IN ('protocol', 'protocol_decrease');
-- One numbering for all protocols of the company, whatever they are for.
CREATE UNIQUE INDEX vat_document_protocol_number_key
  ON app.vat_document (company_id, number) WHERE kind IN ('protocol', 'protocol_decrease');
CREATE INDEX vat_document_charge_month_idx
  ON app.vat_document (company_id, charge_month) WHERE charge_month IS NOT NULL;

ALTER TABLE app.vat_document_line
  -- чл. 117, ал. 2, т. 3: the quantity and kind of the goods, or the kind of the service.
  ADD COLUMN quantity numeric(19, 4) CHECK (quantity > 0),
  ADD COLUMN unit text CHECK (length(trim(unit)) BETWEEN 1 AND 20),
  ADD CONSTRAINT vat_document_line_quantity_unit_check CHECK ((quantity IS NULL) = (unit IS NULL));

-- ---------------------------------------------------------------------------
-- Annulment (чл. 117а; ППЗДДС приложение № 12, "Изисквания към записите при анулиране")
-- ---------------------------------------------------------------------------
CREATE TABLE app.vat_protocol_annulment (
  office_id        uuid NOT NULL,
  company_id       uuid NOT NULL,
  document_id      uuid NOT NULL,
  annulled_on      date NOT NULL,
  -- "а в погрешно съставения се посочва основанието за анулирането" (чл. 117а, ал. 3)
  reason           text NOT NULL CHECK (length(trim(reason)) BETWEEN 3 AND 500),
  -- Annulled in the month it was issued: zeros in the sales ledger, not in the purchases.
  -- Later: a record with the opposite sign in both ledgers of the month of annulment.
  same_period      boolean NOT NULL,
  ledger_month     date NOT NULL CHECK (ledger_month = date_trunc('month', ledger_month)::date),
  reversal_id      uuid NOT NULL UNIQUE,
  charge_reversal_id uuid UNIQUE,
  created_by       uuid NOT NULL DEFAULT app.current_user_id() REFERENCES app.users (id),
  created_at       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (document_id),
  FOREIGN KEY (office_id, company_id) REFERENCES app.company (office_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (office_id, company_id, document_id) REFERENCES app.vat_document (office_id, company_id, id),
  FOREIGN KEY (office_id, company_id, reversal_id) REFERENCES app.journal_entry (office_id, company_id, id),
  FOREIGN KEY (office_id, company_id, charge_reversal_id) REFERENCES app.journal_entry (office_id, company_id, id)
);

-- A locked month takes nothing (CLAUDE.md, rule 4): its VAT ledgers included, also when the
-- entry of the document is in another month.
CREATE FUNCTION app.month_is_locked(p_company_id uuid, p_month date) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, app AS $$
  SELECT EXISTS (SELECT 1 FROM app.period
                  WHERE company_id = p_company_id AND start_date = p_month AND locked_at IS NOT NULL)
$$;
REVOKE ALL ON FUNCTION app.month_is_locked(uuid, date) FROM PUBLIC;

CREATE FUNCTION app.guard_vat_protocol_annulment() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, app AS $$
DECLARE
  d app.vat_document%ROWTYPE;
BEGIN
  SELECT * INTO d FROM app.vat_document
   WHERE id = NEW.document_id AND office_id = NEW.office_id AND company_id = NEW.company_id
   FOR UPDATE;
  IF NOT FOUND OR d.status <> 'posted' OR d.kind NOT IN ('protocol', 'protocol_decrease') THEN
    RAISE EXCEPTION 'Анулира се само осчетоводен протокол.' USING ERRCODE = '23514';
  END IF;
  IF NEW.annulled_on < d.issue_date THEN
    RAISE EXCEPTION 'Датата на анулиране е преди датата на протокола (%).',
      to_char(d.issue_date, 'DD.MM.YYYY') USING ERRCODE = '23514';
  END IF;
  IF EXISTS (SELECT 1 FROM app.vat_document r
              WHERE r.related_id = d.id AND r.status = 'posted'
                AND NOT EXISTS (SELECT 1 FROM app.vat_protocol_annulment a WHERE a.document_id = r.id)) THEN
    RAISE EXCEPTION 'Към протокола има нов протокол по чл. 117, ал. 4. Първо анулирайте него.'
      USING ERRCODE = '23514';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM app.journal_entry e
                  WHERE e.id = NEW.reversal_id AND e.reverses_entry_id = d.entry_id AND e.status = 'posted')
     OR (d.charge_entry_id IS NULL) <> (NEW.charge_reversal_id IS NULL)
     OR (d.charge_entry_id IS NOT NULL AND NOT EXISTS (
           SELECT 1 FROM app.journal_entry e
            WHERE e.id = NEW.charge_reversal_id AND e.reverses_entry_id = d.charge_entry_id
              AND e.status = 'posted')) THEN
    RAISE EXCEPTION 'Статиите на протокола не са сторнирани.' USING ERRCODE = '23514';
  END IF;
  NEW.same_period := date_trunc('month', NEW.annulled_on) = date_trunc('month', d.issue_date);
  NEW.ledger_month := CASE WHEN NEW.same_period THEN d.charge_month
                           ELSE date_trunc('month', NEW.annulled_on)::date END;
  IF app.month_is_locked(NEW.company_id, NEW.ledger_month)
     OR (NOT NEW.same_period AND app.month_is_locked(NEW.company_id, greatest(NEW.ledger_month, d.ledger_month)))
     OR (NEW.same_period AND app.month_is_locked(NEW.company_id, d.ledger_month)) THEN
    RAISE EXCEPTION 'Месецът на дневника е заключен.' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER guard BEFORE INSERT ON app.vat_protocol_annulment
  FOR EACH ROW EXECUTE FUNCTION app.guard_vat_protocol_annulment();

ALTER TABLE app.vat_protocol_annulment ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY vat_protocol_annulment_select ON app.vat_protocol_annulment FOR SELECT TO app_user
  USING (office_id = (SELECT app.current_office_id()) AND company_id = (SELECT app.current_company_id())
         AND (SELECT app.has_company_access(app.current_office_id(), app.current_company_id()))
         AND (SELECT app.can_view_accounting()));
CREATE POLICY vat_protocol_annulment_insert ON app.vat_protocol_annulment FOR INSERT TO app_user
  WITH CHECK (office_id = (SELECT app.current_office_id()) AND company_id = (SELECT app.current_company_id())
              AND (SELECT app.has_company_access(app.current_office_id(), app.current_company_id()))
              AND (SELECT app.can_post_accounting()));
-- Append-only: an annulment is never changed or withdrawn ("Не могат да се анулират записи,
-- чрез които са анулирани документи").
GRANT SELECT, INSERT ON app.vat_protocol_annulment TO app_user;
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON app.vat_protocol_annulment
  FOR EACH ROW EXECUTE FUNCTION app.audit_row();

-- ---------------------------------------------------------------------------
-- The records of the two ledgers: which document, in which book, month and sign. The
-- ledgers, the reconciliation with the VAT accounts and SAF-T all read this one view.
-- ---------------------------------------------------------------------------
-- One arm per case, so a filter on the month uses the indexes of vat_document.
CREATE VIEW app.vat_ledger_record WITH (security_invoker = true) AS
-- Invoices and notes: one ledger, by their direction.
SELECT d.office_id, d.company_id, d.id AS document_id, d.direction AS book, d.ledger_month AS month,
       false AS is_annulment, CASE d.kind WHEN 'credit_note' THEN -1 ELSE 1 END AS sign,
       true AS listed, d.entry_id, ARRAY[d.entry_id] AS vat_entry_ids
  FROM app.vat_document d
 WHERE d.status = 'posted' AND d.charge_basis IS NULL
UNION ALL
-- A protocol in the sales ledger: the self-charged tax. Annulled in its own month: zeros.
SELECT d.office_id, d.company_id, d.id, 'sale', d.charge_month, false,
       CASE WHEN a.same_period THEN 0 WHEN d.kind = 'protocol_decrease' THEN -1 ELSE 1 END,
       true, d.entry_id,
       CASE WHEN a.same_period
         THEN ARRAY[coalesce(d.charge_entry_id, d.entry_id), coalesce(a.charge_reversal_id, a.reversal_id)]
         ELSE ARRAY[coalesce(d.charge_entry_id, d.entry_id)] END
  FROM app.vat_document d LEFT JOIN app.vat_protocol_annulment a ON a.document_id = d.id
 WHERE d.status = 'posted' AND d.charge_month IS NOT NULL
UNION ALL
-- The same protocol in the purchase ledger: the credit. Annulled in its own month: not listed.
SELECT d.office_id, d.company_id, d.id, 'purchase', d.ledger_month, false,
       CASE WHEN a.same_period THEN 0 WHEN d.kind = 'protocol_decrease' THEN -1 ELSE 1 END,
       a.same_period IS NOT TRUE, d.entry_id,
       CASE WHEN a.same_period
         THEN ARRAY[coalesce(d.charge_entry_id, d.entry_id), coalesce(a.charge_reversal_id, a.reversal_id)]
         ELSE ARRAY[coalesce(d.charge_entry_id, d.entry_id)] END
  FROM app.vat_document d LEFT JOIN app.vat_protocol_annulment a ON a.document_id = d.id
 WHERE d.status = 'posted' AND d.charge_basis IS NOT NULL
UNION ALL
-- Annulled later: a record with the opposite sign in both ledgers (never before the credit).
SELECT d.office_id, d.company_id, d.id, b.book,
       CASE b.book WHEN 'sale' THEN a.ledger_month ELSE greatest(a.ledger_month, d.ledger_month) END, true,
       CASE d.kind WHEN 'protocol_decrease' THEN 1 ELSE -1 END,
       true, a.reversal_id, ARRAY[coalesce(a.charge_reversal_id, a.reversal_id)]
  FROM app.vat_protocol_annulment a JOIN app.vat_document d ON d.id = a.document_id
 CROSS JOIN (VALUES ('sale'), ('purchase')) AS b (book)
 WHERE NOT a.same_period;
GRANT SELECT ON app.vat_ledger_record TO app_user;

-- ---------------------------------------------------------------------------
-- Guards
-- ---------------------------------------------------------------------------
CREATE FUNCTION app.guard_protocol_number() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, app AS $$
BEGIN
  -- Depth 1 = a user's statement; deeper = the numbering in guard_vat_document.
  IF NEW.next_protocol_number <> OLD.next_protocol_number AND pg_trigger_depth() = 1
     AND EXISTS (SELECT 1 FROM app.vat_document
                  WHERE company_id = NEW.company_id AND kind IN ('protocol', 'protocol_decrease')) THEN
    RAISE EXCEPTION 'Номерацията на протоколите е започнала и не се променя (ППЗДДС, чл. 80, ал. 2).'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER guard_protocol_number BEFORE UPDATE ON app.vat_setting
  FOR EACH ROW EXECUTE FUNCTION app.guard_protocol_number();

CREATE OR REPLACE FUNCTION app.guard_vat_document() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, app AS $$
DECLARE
  bad record;
  v_is_protocol boolean;
  v_day numeric;
  v_days numeric;
  v_number bigint;
  orig app.vat_document%ROWTYPE;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status = 'posted' THEN
      RAISE EXCEPTION 'Осчетоводен документ не се изтрива.' USING ERRCODE = '23514';
    END IF;
    IF OLD.kind IN ('protocol', 'protocol_decrease') THEN
      RAISE EXCEPTION 'Протокол с номер не се изтрива: номерата са без пропуски (ППЗДДС, чл. 80, ал. 2).'
        USING ERRCODE = '23514';
    END IF;
    RETURN OLD;
  END IF;
  IF TG_OP = 'UPDATE' AND OLD.status = 'posted' THEN
    RAISE EXCEPTION 'Осчетоводен документ не се променя. Коригира се с известие или сторно.'
      USING ERRCODE = '23514';
  END IF;
  v_is_protocol := NEW.kind IN ('protocol', 'protocol_decrease');
  IF TG_OP = 'UPDATE' AND (v_is_protocol OR OLD.kind IN ('protocol', 'protocol_decrease'))
     AND (NEW.number, NEW.kind, NEW.issue_date, NEW.tax_event_date, NEW.charge_month, NEW.chargeable_date,
          NEW.charge_basis, NEW.related_id, NEW.counterparty_id)
         IS DISTINCT FROM
         (OLD.number, OLD.kind, OLD.issue_date, OLD.tax_event_date, OLD.charge_month, OLD.chargeable_date,
          OLD.charge_basis, OLD.related_id, OLD.counterparty_id) THEN
    RAISE EXCEPTION 'Поправки в протокол не се разрешават (ЗДДС, чл. 117а).' USING ERRCODE = '23514';
  END IF;

  IF v_is_protocol AND TG_OP = 'INSERT' THEN
    IF NEW.related_id IS NOT NULL THEN
      SELECT * INTO orig FROM app.vat_document
       WHERE id = NEW.related_id AND company_id = NEW.company_id FOR UPDATE;
      IF NOT FOUND OR orig.kind <> 'protocol' OR orig.related_id IS NOT NULL OR orig.status <> 'posted'
         OR orig.counterparty_id <> NEW.counterparty_id
         OR orig.charge_basis IS DISTINCT FROM NEW.charge_basis THEN
        RAISE EXCEPTION 'Новият протокол по чл. 117, ал. 4 е към първоначален протокол за същия доставчик и основание.'
          USING ERRCODE = '23514';
      END IF;
      IF EXISTS (SELECT 1 FROM app.vat_protocol_annulment WHERE document_id = orig.id) THEN
        RAISE EXCEPTION 'Първоначалният протокол е анулиран.' USING ERRCODE = '23514';
      END IF;
      IF NEW.issue_date < orig.issue_date THEN
        RAISE EXCEPTION 'Новият протокол е с дата преди първоначалния.' USING ERRCODE = '23514';
      END IF;
    END IF;
    -- When the tax is chargeable.
    IF NEW.related_id IS NOT NULL OR NEW.charge_basis NOT IN ('acquisition', 'acquisition_exempt') THEN
      -- чл. 25, ал. 6 and чл. 163а, ал. 3: on the tax event. A change of the base (чл. 117,
      -- ал. 5): the date of the circumstance, which tax_event_date holds.
      NEW.chargeable_date := NEW.tax_event_date;
    ELSE
      -- чл. 63, ал. 3–5.
      v_day := app.legal_numeric('vat_acquisition_chargeable_day', NEW.tax_event_date);
      IF v_day IS NULL THEN
        RAISE EXCEPTION 'Няма правило за изискуемостта на данъка при ВОП към %.',
          to_char(NEW.tax_event_date, 'DD.MM.YYYY') USING ERRCODE = '23514';
      END IF;
      NEW.chargeable_date := (date_trunc('month', NEW.tax_event_date) + interval '1 month')::date + (v_day::int - 1);
      IF NEW.supplier_doc_date < NEW.chargeable_date AND NOT NEW.supplier_doc_advance THEN
        NEW.chargeable_date := NEW.supplier_doc_date;
      END IF;
    END IF;
    -- чл. 86, ал. 1: the tax is charged by whom it has become chargeable for, not earlier.
    IF NEW.issue_date < NEW.chargeable_date THEN
      RAISE EXCEPTION 'Данъкът става изискуем на %. Протоколът се издава на тази дата или след нея.',
        to_char(NEW.chargeable_date, 'DD.MM.YYYY') USING ERRCODE = '23514';
    END IF;
    IF NEW.charge_basis = 'annex2_part2'
       AND app.legal_numeric('vat_reverse_charge_annex2_part2', NEW.tax_event_date) IS NULL THEN
      RAISE EXCEPTION 'Обратното начисляване по приложение № 2, част втора не се прилага към %.',
        to_char(NEW.tax_event_date, 'DD.MM.YYYY') USING ERRCODE = '23514';
    END IF;
    -- чл. 86, ал. 2: due for the month of issue, or, when issued late, for the month the tax
    -- became chargeable (ППЗДДС чл. 81, ал. 5: in both ledgers).
    v_days := app.legal_numeric('vat_protocol_issue_days', NEW.issue_date);
    IF v_days IS NULL THEN
      RAISE EXCEPTION 'Няма срок за издаване на протокол към %.', to_char(NEW.issue_date, 'DD.MM.YYYY')
        USING ERRCODE = '23514';
    END IF;
    IF NEW.issue_date <= NEW.chargeable_date + v_days::int THEN
      NEW.charge_month := date_trunc('month', NEW.issue_date)::date;
      NEW.ledger_month := coalesce(NEW.ledger_month, NEW.charge_month);
    ELSE
      NEW.charge_month := date_trunc('month', NEW.chargeable_date)::date;
      IF NEW.ledger_month IS DISTINCT FROM NEW.charge_month AND NEW.ledger_month IS NOT NULL THEN
        RAISE EXCEPTION 'Протоколът е издаден след срока: кредитът е в месеца, в който данъкът е станал изискуем (ЗДДС, чл. 73а, ал. 2).'
          USING ERRCODE = '23514';
      END IF;
      NEW.ledger_month := NEW.charge_month;
    END IF;
    -- The number, last: the row of the settings is locked until the end of the transaction,
    -- so two protocols never get the same number and a failed one leaves no gap.
    INSERT INTO app.vat_setting AS s (office_id, company_id, next_protocol_number)
    VALUES (NEW.office_id, NEW.company_id, 2)
    ON CONFLICT (company_id) DO UPDATE SET next_protocol_number = s.next_protocol_number + 1
    RETURNING s.next_protocol_number - 1 INTO v_number;
    NEW.number := lpad(v_number::text, 10, '0');
  END IF;

  -- The default ledger month: the month of the tax event (ЗДДС чл. 72, ал. 1).
  NEW.ledger_month := coalesce(NEW.ledger_month, date_trunc('month', NEW.tax_event_date)::date);
  IF app.month_is_locked(NEW.company_id, NEW.ledger_month)
     OR app.month_is_locked(NEW.company_id, NEW.charge_month) THEN
    RAISE EXCEPTION 'Месецът на дневника е заключен.' USING ERRCODE = '23514';
  END IF;
  IF NEW.status = 'posted' THEN
    SELECT l.line_no, l.rate_key, l.rate_percent, app.legal_numeric(l.rate_key, NEW.tax_event_date) AS legal
      INTO bad
      FROM app.vat_document_line l
     WHERE l.document_id = NEW.id AND l.rate_key IS NOT NULL
       AND app.legal_numeric(l.rate_key, NEW.tax_event_date) IS DISTINCT FROM l.rate_percent
     ORDER BY l.line_no LIMIT 1;
    IF FOUND THEN
      IF bad.legal IS NULL THEN
        RAISE EXCEPTION 'Ред %: няма проверена ставка „%“ към %. Ставките се въвеждат от официален източник.',
          bad.line_no, bad.rate_key, to_char(NEW.tax_event_date, 'DD.MM.YYYY') USING ERRCODE = '23514';
      END IF;
      RAISE EXCEPTION 'Ред %: ставката към % е %, а не %.', bad.line_no,
        to_char(NEW.tax_event_date, 'DD.MM.YYYY'), bad.legal, bad.rate_percent USING ERRCODE = '23514';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM app.vat_document_line WHERE document_id = NEW.id) THEN
      RAISE EXCEPTION 'Документът няма редове.' USING ERRCODE = '23514';
    END IF;
    IF v_is_protocol THEN
      IF (NEW.charge_entry_id IS NULL) <>
         ((SELECT sum(vat_amount) FROM app.vat_document_line WHERE document_id = NEW.id) = 0) THEN
        RAISE EXCEPTION 'Начисленият данък на протокола няма статия.' USING ERRCODE = '23514';
      END IF;
      IF NEW.charge_basis = 'acquisition_exempt' AND NEW.charge_entry_id IS NOT NULL THEN
        RAISE EXCEPTION 'При освободено ВОП данък не се начислява (ЗДДС, чл. 86, ал. 3).' USING ERRCODE = '23514';
      END IF;
      IF EXISTS (SELECT 1 FROM app.vat_document_line
                  WHERE document_id = NEW.id AND treatment = 'triangular_purchase') THEN
        RAISE EXCEPTION 'Придобиване от посредник в тристранна операция не се въвежда с протокол.'
          USING ERRCODE = '23514';
      END IF;
    END IF;
  END IF;
  RETURN NEW;
END
$$;

-- migrate:down

-- Protocols do not fit the old shape: with protocols in the table the down migration stops at
-- the constraints below, and nothing is lost.
DROP VIEW app.vat_ledger_record;
DROP TABLE app.vat_protocol_annulment;
DROP FUNCTION app.guard_vat_protocol_annulment();
DROP TRIGGER guard_protocol_number ON app.vat_setting;
DROP FUNCTION app.guard_protocol_number();
CREATE OR REPLACE FUNCTION app.guard_vat_document() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, app AS $$
DECLARE
  bad record;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status = 'posted' THEN
      RAISE EXCEPTION 'Осчетоводен документ не се изтрива.' USING ERRCODE = '23514';
    END IF;
    RETURN OLD;
  END IF;
  IF TG_OP = 'UPDATE' AND OLD.status = 'posted' THEN
    RAISE EXCEPTION 'Осчетоводен документ не се променя. Коригира се с известие или сторно.'
      USING ERRCODE = '23514';
  END IF;
  -- The default ledger month: the month of the tax event (ЗДДС чл. 72, ал. 1).
  NEW.ledger_month := coalesce(NEW.ledger_month, date_trunc('month', NEW.tax_event_date)::date);
  IF NEW.status = 'posted' THEN
    SELECT l.line_no, l.rate_key, l.rate_percent, app.legal_numeric(l.rate_key, NEW.tax_event_date) AS legal
      INTO bad
      FROM app.vat_document_line l
     WHERE l.document_id = NEW.id AND l.rate_key IS NOT NULL
       AND app.legal_numeric(l.rate_key, NEW.tax_event_date) IS DISTINCT FROM l.rate_percent
     ORDER BY l.line_no LIMIT 1;
    IF FOUND THEN
      IF bad.legal IS NULL THEN
        RAISE EXCEPTION 'Ред %: няма проверена ставка „%“ към %. Ставките се въвеждат от официален източник.',
          bad.line_no, bad.rate_key, to_char(NEW.tax_event_date, 'DD.MM.YYYY') USING ERRCODE = '23514';
      END IF;
      RAISE EXCEPTION 'Ред %: ставката към % е %, а не %.', bad.line_no,
        to_char(NEW.tax_event_date, 'DD.MM.YYYY'), bad.legal, bad.rate_percent USING ERRCODE = '23514';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM app.vat_document_line WHERE document_id = NEW.id) THEN
      RAISE EXCEPTION 'Документът няма редове.' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END
$$;
DROP FUNCTION app.month_is_locked(uuid, date);
ALTER TABLE app.vat_document_line
  DROP CONSTRAINT vat_document_line_quantity_unit_check,
  DROP COLUMN unit,
  DROP COLUMN quantity;
DROP INDEX app.vat_document_charge_month_idx;
DROP INDEX app.vat_document_protocol_number_key;
DROP INDEX app.vat_document_number_key;
CREATE UNIQUE INDEX vat_document_number_key
  ON app.vat_document (company_id, direction, counterparty_id, number)
  WHERE direction = 'purchase';
ALTER TABLE app.vat_document
  DROP CONSTRAINT vat_document_ledger_month_check,
  DROP CONSTRAINT vat_document_protocol_check,
  DROP CONSTRAINT vat_document_related_check,
  DROP CONSTRAINT vat_document_kind_check,
  ADD CONSTRAINT vat_document_kind_check CHECK (kind IN ('invoice', 'debit_note', 'credit_note')),
  ADD CONSTRAINT vat_document_check1 CHECK (kind = 'invoice' OR related_id IS NOT NULL),
  ADD CONSTRAINT vat_document_ledger_month_check CHECK (
    ledger_month = date_trunc('month', ledger_month)::date
    AND ledger_month >= date_trunc('month', tax_event_date)::date
    AND (direction = 'purchase' OR ledger_month = date_trunc('month', tax_event_date)::date)
    AND ledger_month <= (date_trunc('month', tax_event_date) + interval '12 months')::date
  ),
  DROP CONSTRAINT vat_document_charge_entry_fk,
  DROP COLUMN charge_entry_id,
  DROP COLUMN charge_month,
  DROP COLUMN chargeable_date,
  DROP COLUMN supplier_doc_advance,
  DROP COLUMN supplier_doc_date,
  DROP COLUMN supplier_doc_number,
  DROP COLUMN charge_ground,
  DROP COLUMN charge_basis;
ALTER TABLE app.vat_setting DROP COLUMN next_protocol_number;
DO $$
BEGIN
  PERFORM set_config('app.system_actor', 'migration:vat-protocols', true);
  DELETE FROM app.legal_parameter WHERE key IN
    ('vat_protocol_issue_days', 'vat_acquisition_chargeable_day', 'vat_reverse_charge_annex2_part2');
END
$$;
