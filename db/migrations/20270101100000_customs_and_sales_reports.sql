-- migrate:up

-- ============================================================================
-- Two kinds of documents the ledgers lacked (docs/phase9-plan.md step 16, ADR-0079):
--   * customs: the customs document of an import, code 07 in the purchase ledger (ЗДДС
--     чл. 54–56, ППЗДДС чл. 56). The VAT is owed to the customs, not to the supplier.
--   * sales_report: the sales without an invoice, code 81 in the sales ledger (ЗДДС чл. 119,
--     ППЗДДС чл. 112). It has no customer.
-- Both are settled on an account chosen in the document. Neither can be corrected by a debit
-- or credit note, so one entered by mistake is taken out of its ledger with the reversal of
-- its entry, while the month is open.
-- ============================================================================

ALTER TABLE app.vat_document
  ALTER COLUMN counterparty_id DROP NOT NULL,
  ADD COLUMN settlement_account_id uuid,
  ADD COLUMN reversal_id uuid UNIQUE,
  ADD COLUMN withdrawn_on date,
  ADD COLUMN withdrawn_reason text CHECK (length(trim(withdrawn_reason)) BETWEEN 3 AND 500),
  ADD CONSTRAINT vat_document_settlement_fk FOREIGN KEY (office_id, company_id, settlement_account_id)
    REFERENCES app.account (office_id, company_id, id),
  ADD CONSTRAINT vat_document_reversal_fk FOREIGN KEY (office_id, company_id, reversal_id)
    REFERENCES app.journal_entry (office_id, company_id, id),
  ADD CONSTRAINT vat_document_withdrawn_check
    CHECK (num_nulls(reversal_id, withdrawn_on, withdrawn_reason) IN (0, 3)
           AND (reversal_id IS NULL OR status = 'posted')),
  DROP CONSTRAINT vat_document_kind_check,
  ADD CONSTRAINT vat_document_kind_check CHECK (kind IN (
    'invoice', 'debit_note', 'credit_note', 'protocol', 'protocol_decrease',
    'customs', 'sales_report')),
  DROP CONSTRAINT vat_document_related_check,
  ADD CONSTRAINT vat_document_related_check
    CHECK (kind IN ('invoice', 'protocol', 'customs', 'sales_report') OR related_id IS NOT NULL),
  ADD CONSTRAINT vat_document_settled_check CHECK (
    CASE kind
      -- The number has at most 20 characters: приложение № 12, 02-05 and 03-06.
      WHEN 'customs' THEN direction = 'purchase' AND counterparty_id IS NOT NULL
        AND settlement_account_id IS NOT NULL AND related_id IS NULL
        AND number ~ '^[0-9A-Za-zА-Яа-я/-]{1,20}$'
        AND date_trunc('month', issue_date)::date <= ledger_month
      -- чл. 119: drawn up at the latest on the last day of the period.
      WHEN 'sales_report' THEN direction = 'sale' AND counterparty_id IS NULL
        AND settlement_account_id IS NOT NULL AND related_id IS NULL
        AND length(number) <= 20 AND issue_date >= tax_event_date
        AND date_trunc('month', issue_date) = date_trunc('month', tax_event_date)
      ELSE counterparty_id IS NOT NULL AND settlement_account_id IS NULL AND reversal_id IS NULL
    END);

-- The reports have their own numbering; a number taken out by mistake can be entered again.
DROP INDEX app.vat_document_number_key;
CREATE UNIQUE INDEX vat_document_number_key
  ON app.vat_document (company_id, direction, counterparty_id, number)
  WHERE direction = 'purchase' AND kind NOT IN ('protocol', 'protocol_decrease') AND reversal_id IS NULL;
DROP INDEX app.vat_document_sale_number_key;
CREATE UNIQUE INDEX vat_document_sale_number_key
  ON app.vat_document (company_id, direction, number)
  WHERE direction = 'sale' AND kind <> 'sales_report';
CREATE UNIQUE INDEX vat_document_report_number_key
  ON app.vat_document (company_id, number) WHERE kind = 'sales_report' AND reversal_id IS NULL;

CREATE OR REPLACE VIEW app.vat_ledger_record WITH (security_invoker = true) AS
-- Invoices, notes, customs documents and sales reports: one ledger, by their direction.
-- Taken out by mistake (reversal_id): not listed; its two entries cancel each other.
SELECT d.office_id, d.company_id, d.id AS document_id, d.direction AS book, d.ledger_month AS month,
       false AS is_annulment,
       CASE WHEN d.reversal_id IS NOT NULL THEN 0 WHEN d.kind = 'credit_note' THEN -1 ELSE 1 END AS sign,
       d.reversal_id IS NULL AS listed, d.entry_id,
       CASE WHEN d.reversal_id IS NULL THEN ARRAY[d.entry_id] ELSE ARRAY[d.entry_id, d.reversal_id] END AS vat_entry_ids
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
  -- Taken out of its ledger because it was entered by mistake: the only change of a posted
  -- document, once, with the reversal of its entry.
  IF TG_OP = 'UPDATE' AND OLD.status = 'posted' AND OLD.reversal_id IS NULL AND NEW.reversal_id IS NOT NULL
     AND OLD.kind IN ('customs', 'sales_report')
     AND to_jsonb(NEW) - ARRAY['reversal_id', 'withdrawn_on', 'withdrawn_reason']
         = to_jsonb(OLD) - ARRAY['reversal_id', 'withdrawn_on', 'withdrawn_reason'] THEN
    IF NOT EXISTS (SELECT 1 FROM app.journal_entry e
                    WHERE e.id = NEW.reversal_id AND e.reverses_entry_id = OLD.entry_id AND e.status = 'posted') THEN
      RAISE EXCEPTION 'Статията на документа не е сторнирана.' USING ERRCODE = '23514';
    END IF;
    IF app.month_is_locked(OLD.company_id, OLD.ledger_month) THEN
      RAISE EXCEPTION 'Месецът на дневника е заключен.' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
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
    IF NEW.kind = 'customs' AND EXISTS (
         SELECT 1 FROM app.vat_document_line WHERE document_id = NEW.id
            AND treatment NOT IN ('full_credit', 'partial_credit', 'no_credit')) THEN
      RAISE EXCEPTION 'Този вид облагане не се използва в митнически документ.' USING ERRCODE = '23514';
    END IF;
    -- ППЗДДС чл. 112: the rates, the exempt supplies and the others without tax; supplies that
    -- VIES lists by customer need a document with a customer.
    IF NEW.kind = 'sales_report' AND EXISTS (
         SELECT 1 FROM app.vat_document_line WHERE document_id = NEW.id
            AND treatment NOT IN ('domestic_20', 'domestic_9', 'zero_ch3', 'zero_140_146_173',
                                  'supply_69_2', 'exempt')) THEN
      RAISE EXCEPTION 'Този вид облагане не се използва в отчет за продажбите.' USING ERRCODE = '23514';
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

-- With customs documents or sales reports in the table the down migration stops at the
-- constraints below, and nothing is lost.
CREATE OR REPLACE VIEW app.vat_ledger_record WITH (security_invoker = true) AS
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

DROP INDEX app.vat_document_report_number_key;
DROP INDEX app.vat_document_sale_number_key;
CREATE UNIQUE INDEX vat_document_sale_number_key
  ON app.vat_document (company_id, direction, number)
  WHERE direction = 'sale';
DROP INDEX app.vat_document_number_key;
CREATE UNIQUE INDEX vat_document_number_key
  ON app.vat_document (company_id, direction, counterparty_id, number)
  WHERE direction = 'purchase' AND kind NOT IN ('protocol', 'protocol_decrease');
ALTER TABLE app.vat_document
  DROP CONSTRAINT vat_document_settled_check,
  DROP CONSTRAINT vat_document_related_check,
  ADD CONSTRAINT vat_document_related_check
    CHECK (kind IN ('invoice', 'protocol') OR related_id IS NOT NULL),
  DROP CONSTRAINT vat_document_kind_check,
  ADD CONSTRAINT vat_document_kind_check CHECK (kind IN (
    'invoice', 'debit_note', 'credit_note', 'protocol', 'protocol_decrease')),
  DROP CONSTRAINT vat_document_withdrawn_check,
  DROP COLUMN withdrawn_reason,
  DROP COLUMN withdrawn_on,
  DROP COLUMN reversal_id,
  DROP COLUMN settlement_account_id,
  ALTER COLUMN counterparty_id SET NOT NULL;
