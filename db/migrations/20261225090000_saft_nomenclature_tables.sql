-- migrate:up

-- ============================================================================
-- SAF-T nomenclatures of the NRA (docs/phase8-plan.md step 2, ADR-0054).
-- Global reference data like legal_parameter: readable by every authenticated context,
-- never writable by app_user. One SET per version of the official workbook
-- (Приложение 2, SAF-T_BG_Structure_Definition), with source, file hash and a content
-- hash; its ITEMS are immutable. A new NRA version is a new set, loaded by a generated
-- migration (scripts/saft-nomenclatures.py), never an edit of the old one.
-- ============================================================================

CREATE TABLE app.saft_nomenclature_set (
  version        text PRIMARY KEY CHECK (version ~ '^[0-9]+\.[0-9]+(\.[0-9]+)?$'),
  valid_from     date NOT NULL,
  valid_to       date,
  source_url     text NOT NULL CHECK (source_url LIKE 'https://nra.bg/%'),
  source_ref     text NOT NULL CHECK (length(trim(source_ref)) > 0),
  source_file    text NOT NULL CHECK (source_file LIKE 'docs/legal/saf-t/%'),
  source_sha256  text NOT NULL CHECK (source_sha256 ~ '^[0-9a-f]{64}$'),
  item_count     integer NOT NULL CHECK (item_count > 0),
  content_sha256 text NOT NULL CHECK (content_sha256 ~ '^[0-9a-f]{64}$'),
  verified_at    date NOT NULL,
  loaded_at      timestamptz NOT NULL DEFAULT now(),
  CHECK (valid_to IS NULL OR valid_to >= valid_from)
);
-- No two versions are in force on the same day.
ALTER TABLE app.saft_nomenclature_set ADD CONSTRAINT saft_nomenclature_set_no_overlap
  EXCLUDE USING gist (daterange(valid_from, valid_to, '[]') WITH &&);

CREATE TABLE app.saft_nomenclature (
  version    text NOT NULL REFERENCES app.saft_nomenclature_set (version),
  kind       text NOT NULL CHECK (kind IN (
               'account',           -- NRA_Nom_Accounts: AccountID
               'tax',               -- TAX-IMP: TaxType / TaxCode
               'invoice_type',      -- Nom_Invoice_Types: InvoiceType
               'payment_method',    -- Nom_PaymentMethod: PaymentMethod (01/02/03)
               'payment_mechanism', -- Nom_PaymentMethod: PaymentMechanism
               'stock_movement',    -- Stock movement: MovementType / StockMovementType
               'asset_movement',    -- AssetMovementTypes: AssetTransactionType
               'vat_tax_type',      -- VAT_TaxType: TaxType in TaxIDStructure
               'inventory_type',    -- Nom_Inventory_Types: ProductType
               'uom',               -- Unit of Measure
               'country',           -- ISO3166-1-CountryCodes
               'region',            -- ISO3166-2BG - Area Codes
               'currency',          -- ISO4217CurrCodes
               'iban_format',       -- IBAN-ISO13616-1997 (by country code)
               'cn8'                -- NC8_TARIC: ProductCommodityCode
             )),
  code       text NOT NULL CHECK (code ~ '^[0-9A-Za-z-]+$'),
  name       text NOT NULL CHECK (length(trim(name)) > 0),
  name_en    text,
  group_name text,
  -- Further columns of the source sheet, all as text exactly as published.
  attrs      jsonb CHECK (attrs IS NULL OR jsonb_typeof(attrs) = 'object'),
  PRIMARY KEY (version, kind, code)
);
CREATE INDEX saft_nomenclature_name_idx ON app.saft_nomenclature (version, kind, name);

ALTER TABLE app.saft_nomenclature_set ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
ALTER TABLE app.saft_nomenclature     ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY saft_nomenclature_set_select ON app.saft_nomenclature_set FOR SELECT TO app_user USING (true);
CREATE POLICY saft_nomenclature_select ON app.saft_nomenclature FOR SELECT TO app_user USING (true);
GRANT SELECT ON app.saft_nomenclature_set, app.saft_nomenclature TO app_user;

-- The set row is audited (who loaded which file with which hash). Items are covered by the
-- set's content hash instead of thirteen thousand audit rows (ADR-0054).
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON app.saft_nomenclature_set
  FOR EACH ROW EXECUTE FUNCTION app.audit_row();

-- Loaded data is evidence of what the NRA published: never changed. Rows go away only when
-- the migration that loaded them is rolled back (it sets app.saft_nomenclature_unload).
CREATE FUNCTION app.saft_nomenclature_immutable() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' AND current_setting('app.saft_nomenclature_unload', true) = 'on' THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'Номенклатурите на НАП не се променят: новата версия се зарежда като нов набор.'
    USING ERRCODE = '42501';
END
$$;
CREATE TRIGGER immutable BEFORE UPDATE OR DELETE ON app.saft_nomenclature
  FOR EACH ROW EXECUTE FUNCTION app.saft_nomenclature_immutable();
CREATE TRIGGER immutable BEFORE UPDATE OR DELETE ON app.saft_nomenclature_set
  FOR EACH ROW EXECUTE FUNCTION app.saft_nomenclature_immutable();

-- SHA-256 of the canonical item list, the same as scripts/saft-nomenclatures.py computes:
-- one line per item "kind|code|name|name_en|group_name|k:v,k:v" (attrs sorted by key),
-- lines sorted by kind and code in byte order, joined with a newline.
CREATE FUNCTION app.saft_nomenclature_digest(p_version text) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, app AS $$
  SELECT encode(sha256(convert_to(coalesce(string_agg(line, E'\n' ORDER BY kind COLLATE "C", code COLLATE "C"), ''), 'UTF8')), 'hex')
  FROM (
    SELECT n.kind, n.code,
           concat_ws('|', n.kind, n.code, n.name, coalesce(n.name_en, ''), coalesce(n.group_name, ''),
             coalesce((SELECT string_agg(e.key || ':' || e.value, ',' ORDER BY e.key COLLATE "C")
                       FROM jsonb_each_text(n.attrs) e), '')) AS line
    FROM app.saft_nomenclature n
    WHERE n.version = p_version
  ) s
$$;
GRANT EXECUTE ON FUNCTION app.saft_nomenclature_digest(text) TO app_user;

-- The version in force on a date; NULL when none (callers then refuse to generate a file).
CREATE FUNCTION app.saft_version_on(p_on date) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, app AS $$
  SELECT version FROM app.saft_nomenclature_set
  WHERE valid_from <= p_on AND (valid_to IS NULL OR p_on <= valid_to)
$$;
GRANT EXECUTE ON FUNCTION app.saft_version_on(date) TO app_user;

-- migrate:down

DROP FUNCTION app.saft_version_on(date);
DROP FUNCTION app.saft_nomenclature_digest(text);
DROP TABLE app.saft_nomenclature;
DROP TABLE app.saft_nomenclature_set;
DROP FUNCTION app.saft_nomenclature_immutable();
