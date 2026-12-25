-- migrate:up

-- ============================================================================
-- Data the SAF-T monthly file needs and the books do not have (phase 8 step 5, ADR-0057).
-- Source: docs/legal/saf-t/BG_SAFT_Schema_V_1.0.3.xsd and
-- SAF-T_BG_Structure_Definition_V_1.0.3.xlsx, sheet "5. Structures":
--   * Header/Company (CompanyHeaderStructure): Address [1..n] with City and Country
--     mandatory (S.AD.5, S.AD.8); Contact [1..n] whose ContactPerson, Telephone and Email
--     are mandatory in the header (S.CTH.1, S.CTH.2, S.CTH.4); lengths from the simple
--     types (SAFmiddle2textType 70, SAFmiddle1textType 35, SAFshorttextType 18).
--   * Header/Ownership (OwnershipStructure): IsPartOfGroup 1..5 (S.O.1); the ultimate
--     parent (S.O.7–S.O.11) only for "3" and "4", otherwise the file carries "00". The
--     beneficial owners (S.O.2–S.O.6) are optional and NOT kept: the NRA takes them from the
--     Registry Agency, and S.O.3 is an ЕГН (CLAUDE.md rule 7).
--   * Customers/Suppliers (CompanyStructure): City is mandatory in the address (S.AD.5),
--     and RelatedParty Y/N is mandatory (S.C.7, §1, т. 3 ДР ДОПК). The counterparty gets a
--     city and a related-party flag; the existing free-text address stays the street.
-- The company's bank accounts (Header/Company/BankAccount, mandatory) already exist
-- (app.bank_account, IBAN encrypted, ADR-0024).
-- ============================================================================

CREATE TABLE app.company_saft_profile (
  office_id               uuid NOT NULL,
  company_id              uuid NOT NULL,
  street_name             text CHECK (length(street_name) <= 70),
  street_number           text CHECK (length(street_number) <= 18),
  city                    text NOT NULL CHECK (length(trim(city)) BETWEEN 1 AND 35),
  postal_code             text CHECK (length(postal_code) <= 18),
  region                  text CHECK (region ~ '^BG-[0-9]{2}$'),
  contact_first_name      text NOT NULL CHECK (length(trim(contact_first_name)) BETWEEN 1 AND 35),
  contact_last_name       text NOT NULL CHECK (length(trim(contact_last_name)) BETWEEN 1 AND 70),
  contact_phone           text NOT NULL CHECK (length(trim(contact_phone)) BETWEEN 1 AND 18),
  contact_email           text NOT NULL CHECK (length(trim(contact_email)) BETWEEN 3 AND 70
                                               AND contact_email ~ '^[^@\s]+@[^@\s]+$'),
  group_status            text NOT NULL DEFAULT '5' CHECK (group_status IN ('1', '2', '3', '4', '5')),
  parent_name_bg          text CHECK (length(trim(parent_name_bg)) BETWEEN 1 AND 70),
  parent_eik_bg           text CHECK (parent_eik_bg ~ '^[0-9]{9}([0-9]{4})?$'),
  parent_name_foreign     text CHECK (length(trim(parent_name_foreign)) BETWEEN 1 AND 70),
  parent_name_foreign_lat text CHECK (length(trim(parent_name_foreign_lat)) BETWEEN 1 AND 70),
  parent_country          text CHECK (parent_country ~ '^[A-Z]{2}$' AND parent_country <> 'BG'),
  updated_at              timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id),
  FOREIGN KEY (office_id, company_id) REFERENCES app.company (office_id, id) ON DELETE RESTRICT,
  -- S.O.7–S.O.11: a parent only for "part of a group" (3, 4); a Bulgarian parent has a name
  -- and ЕИК, a foreign one a Cyrillic and a Latin name and a country. One of the two.
  CONSTRAINT company_saft_profile_parent CHECK (
    CASE WHEN group_status IN ('3', '4') THEN
      (parent_name_bg IS NOT NULL) <> (parent_name_foreign IS NOT NULL)
    ELSE
      num_nulls(parent_name_bg, parent_eik_bg, parent_name_foreign, parent_name_foreign_lat,
                parent_country) = 5
    END),
  CONSTRAINT company_saft_profile_parent_pairs CHECK (
    (parent_name_bg IS NULL) = (parent_eik_bg IS NULL)
    AND num_nulls(parent_name_foreign, parent_name_foreign_lat, parent_country) IN (0, 3))
);

-- Region and country must exist in the NRA nomenclatures (ISO 3166-2:BG, ISO 3166-1).
CREATE FUNCTION app.guard_company_saft_profile() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, app AS $$
BEGIN
  IF NEW.region IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM app.saft_nomenclature WHERE kind = 'region' AND code = NEW.region) THEN
    RAISE EXCEPTION 'Областта % я няма в номенклатурата на НАП.', NEW.region USING ERRCODE = '23514';
  END IF;
  IF NEW.parent_country IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM app.saft_nomenclature WHERE kind = 'country' AND code = NEW.parent_country) THEN
    RAISE EXCEPTION 'Кодът на държава % го няма в номенклатурата на НАП.', NEW.parent_country
      USING ERRCODE = '23514';
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END
$$;
CREATE TRIGGER guard BEFORE INSERT OR UPDATE ON app.company_saft_profile
  FOR EACH ROW EXECUTE FUNCTION app.guard_company_saft_profile();

ALTER TABLE app.company_saft_profile ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY company_saft_profile_select ON app.company_saft_profile FOR SELECT TO app_user
  USING (office_id = (SELECT app.current_office_id()) AND company_id = (SELECT app.current_company_id())
         AND (SELECT app.has_company_access(app.current_office_id(), app.current_company_id()))
         AND (SELECT app.can_view_accounting()));
CREATE POLICY company_saft_profile_insert ON app.company_saft_profile FOR INSERT TO app_user
  WITH CHECK (office_id = (SELECT app.current_office_id()) AND company_id = (SELECT app.current_company_id())
              AND (SELECT app.has_company_access(app.current_office_id(), app.current_company_id()))
              AND (SELECT app.can_manage_chart()));
CREATE POLICY company_saft_profile_update ON app.company_saft_profile FOR UPDATE TO app_user
  USING (office_id = (SELECT app.current_office_id()) AND company_id = (SELECT app.current_company_id())
         AND (SELECT app.has_company_access(app.current_office_id(), app.current_company_id()))
         AND (SELECT app.can_manage_chart()))
  WITH CHECK (office_id = (SELECT app.current_office_id()) AND company_id = (SELECT app.current_company_id()));
GRANT SELECT, INSERT, UPDATE ON app.company_saft_profile TO app_user;
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON app.company_saft_profile
  FOR EACH ROW EXECUTE FUNCTION app.audit_row();

-- Counterparties: City (S.AD.5) and RelatedParty (S.C.7).
ALTER TABLE app.counterparty
  ADD COLUMN city text CHECK (length(trim(city)) BETWEEN 1 AND 35),
  ADD COLUMN related_party boolean NOT NULL DEFAULT false;

-- migrate:down

ALTER TABLE app.counterparty DROP COLUMN related_party, DROP COLUMN city;
DROP TABLE app.company_saft_profile;
DROP FUNCTION app.guard_company_saft_profile();
