import {
  AUDIT_FILE_CLOSE,
  AUDIT_FILE_OPEN,
  GL_ENTRIES_CLOSE,
  SAFT_NO_TAX_CODE,
  SAFT_NO_TAX_TYPE,
  SAFT_PAYMENT_CASH,
  SAFT_PAYMENT_NONCASH,
  SAFT_PLACEHOLDER_PRODUCT,
  saftVatTaxCode,
  glAccountXml,
  glEntriesOpen,
  headerXml,
  invoiceXml,
  isSaftCashAccount,
  isSaftMoneyAccount,
  partyXml,
  paymentXml,
  placeholderInvoiceXml,
  placeholderPartyXml,
  placeholderPaymentXml,
  placeholderTransactionXml,
  productXml,
  saftMonthlyFileName,
  saftPartyId,
  saftPartySide,
  sectionClose,
  sectionOpen,
  tagClose,
  tagOpen,
  taxTableXml,
  transactionXml,
  uomTableXml,
  type SaftAccountType,
  type SaftIssue,
  type SaftOwnership,
  type SaftParty,
  type SaftPartySide,
  type SaftTaxCode,
  type LedgerSign,
  type VatChargeBasis,
  type VatDirection,
  type VatDocumentKind,
  type VatTreatment,
  compareNames,
} from '@kantora/domain';
import Decimal from 'decimal.js';
import type { PoolClient } from 'pg';
import { ibanContext } from './bank-accounts';
import { decryptField, type FieldKeys } from './field-crypto';
import { saftReadinessFor } from './saft-mapping';

/**
 * The SAF-T monthly file (phase 8 step 5, ADR-0057). Everything runs inside withTenant, in
 * one transaction, so the file is one consistent snapshot of the books. Entries, documents
 * and payments are read in batches (keyset pages) and written out as they come: a company
 * with a million entries never has them all in memory.
 */

// ---------------------------------------------------------------------------
// Company data for the header
// ---------------------------------------------------------------------------

export type SaftCompanyProfile = {
  street: string | null;
  number: string | null;
  city: string;
  postalCode: string | null;
  region: string | null;
  contactFirstName: string;
  contactLastName: string;
  contactPhone: string;
  contactEmail: string;
  groupStatus: SaftOwnership['groupStatus'];
  parentNameBg: string | null;
  parentEikBg: string | null;
  parentNameForeign: string | null;
  parentNameForeignLatin: string | null;
  parentCountry: string | null;
};

export async function saftCompanyProfile(c: PoolClient): Promise<SaftCompanyProfile | null> {
  const r = await c.query<SaftCompanyProfile>(
    `SELECT street_name AS street, street_number AS number, city, postal_code AS "postalCode",
            region, contact_first_name AS "contactFirstName", contact_last_name AS "contactLastName",
            contact_phone AS "contactPhone", contact_email AS "contactEmail",
            group_status AS "groupStatus", parent_name_bg AS "parentNameBg",
            parent_eik_bg AS "parentEikBg", parent_name_foreign AS "parentNameForeign",
            parent_name_foreign_lat AS "parentNameForeignLatin", parent_country AS "parentCountry"
     FROM app.company_saft_profile WHERE company_id = app.current_company_id()`,
  );
  return r.rows[0] ?? null;
}

/** Inserts or replaces the company's header data. The database checks every field. */
export async function saveSaftCompanyProfile(c: PoolClient, p: SaftCompanyProfile): Promise<void> {
  const part = p.groupStatus === '3' || p.groupStatus === '4';
  await c.query(
    `INSERT INTO app.company_saft_profile
       (office_id, company_id, street_name, street_number, city, postal_code, region,
        contact_first_name, contact_last_name, contact_phone, contact_email, group_status,
        parent_name_bg, parent_eik_bg, parent_name_foreign, parent_name_foreign_lat, parent_country)
     VALUES (app.current_office_id(), app.current_company_id(), $1, $2, $3, $4, $5, $6, $7, $8, $9,
             $10, $11, $12, $13, $14, $15)
     ON CONFLICT (company_id) DO UPDATE SET
       street_name = EXCLUDED.street_name, street_number = EXCLUDED.street_number,
       city = EXCLUDED.city, postal_code = EXCLUDED.postal_code, region = EXCLUDED.region,
       contact_first_name = EXCLUDED.contact_first_name, contact_last_name = EXCLUDED.contact_last_name,
       contact_phone = EXCLUDED.contact_phone, contact_email = EXCLUDED.contact_email,
       group_status = EXCLUDED.group_status, parent_name_bg = EXCLUDED.parent_name_bg,
       parent_eik_bg = EXCLUDED.parent_eik_bg, parent_name_foreign = EXCLUDED.parent_name_foreign,
       parent_name_foreign_lat = EXCLUDED.parent_name_foreign_lat,
       parent_country = EXCLUDED.parent_country`,
    [
      p.street || null,
      p.number || null,
      p.city,
      p.postalCode || null,
      p.region || null,
      p.contactFirstName,
      p.contactLastName,
      p.contactPhone,
      p.contactEmail,
      p.groupStatus,
      part ? p.parentNameBg || null : null,
      part ? p.parentEikBg || null : null,
      part ? p.parentNameForeign || null : null,
      part ? p.parentNameForeignLatin || null : null,
      part ? p.parentCountry || null : null,
    ],
  );
}

/** City, related-party flag and, when given, country of a counterparty (S.AD.5, S.C.7). */
export async function setCounterpartySaft(
  c: PoolClient,
  id: string,
  city: string | null,
  relatedParty: boolean,
  country: string | null = null,
): Promise<boolean> {
  const r = await c.query(
    `UPDATE app.counterparty SET city = $2, related_party = $3, country = coalesce($4, country)
     WHERE id = $1`,
    [id, city?.trim() || null, relatedParty, country],
  );
  return (r.rowCount ?? 0) > 0;
}

/**
 * The Header of a SAF-T file (any of the three) for the current company. The readiness
 * check has made sure the EIK and the header data exist; the IBANs are decrypted only here.
 */
export async function saftHeaderXml(
  c: PoolClient,
  o: {
    keys: FieldKeys;
    companyId: string;
    software: SaftSoftware;
    version: string;
    from: string;
    to: string;
    kind: 'M' | 'A' | 'D';
  },
): Promise<string> {
  const company = (
    await c.query<{ eik: string | null; name: string; vat_number: string | null; today: string }>(
      `SELECT eik, name, vat_number,
              to_char((now() AT TIME ZONE 'Europe/Sofia')::date, 'YYYY-MM-DD') AS today
       FROM app.company WHERE id = app.current_company_id()`,
    )
  ).rows[0];
  const profile = await saftCompanyProfile(c);
  if (!company?.eik || !profile) throw new Error('SAF-T header data missing after readiness');
  const banks = await c.query<{ iban_enc: string }>(
    'SELECT iban_enc FROM app.bank_account WHERE is_active ORDER BY name, id',
  );
  return headerXml({
    version: o.version,
    created: company.today,
    software: o.software,
    company: {
      eik: company.eik,
      name: company.name,
      vatNumber: company.vat_number,
      address: {
        street: profile.street,
        number: profile.number,
        city: profile.city,
        postalCode: profile.postalCode,
        region: profile.region,
        country: 'BG',
      },
      contact: {
        firstName: profile.contactFirstName,
        lastName: profile.contactLastName,
        phone: profile.contactPhone,
        email: profile.contactEmail,
      },
      ibans: banks.rows.map((b) => decryptField(o.keys, b.iban_enc, ibanContext(o.companyId))),
    },
    ownership: profile,
    from: o.from,
    to: o.to,
    kind: o.kind,
  });
}

// ---------------------------------------------------------------------------
// The file
// ---------------------------------------------------------------------------

export type SaftSoftware = { company: string; id: string; version: string };

export type SaftMonthlySummary = {
  fileName: string;
  version: string;
  entries: number;
  glDebit: string;
  glCredit: string;
  sales: { count: number; debit: string; credit: string };
  purchases: { count: number; debit: string; credit: string };
  payments: { count: number; debit: string; credit: string };
  customers: number;
  suppliers: number;
};

export type SaftMonthlyResult =
  { ok: true; summary: SaftMonthlySummary } | { ok: false; issues: SaftIssue[] };

const pad = (n: number) => String(n).padStart(2, '0');
const PAGE = 500;

type PartyRow = {
  id: string;
  name: string;
  eik: string | null;
  vat_number: string | null;
  country: string;
  address: string;
  city: string | null;
  related_party: boolean;
};

/**
 * Writes the monthly file of the current company for `year`/`month` through `write`.
 * Nothing is written if the readiness check has errors; they are returned instead.
 * `write` may be slow (a network stream): each chunk is awaited before the next query.
 */
export async function writeSaftMonthly(
  c: PoolClient,
  o: {
    year: number;
    month: number;
    keys: FieldKeys;
    companyId: string;
    software: SaftSoftware;
    write: (chunk: string) => Promise<void> | void;
  },
): Promise<SaftMonthlyResult> {
  const from = `${o.year}-${pad(o.month)}-01`;
  const to = `${o.year}-${pad(o.month)}-${pad(new Date(Date.UTC(o.year, o.month, 0)).getUTCDate())}`;
  const ready = await saftReadinessFor(c, from, to);
  const blocking = ready.issues.filter((i) => i.severity === 'error');
  if (!ready.version || blocking.length) return { ok: false, issues: blocking };
  const version = ready.version;

  const company = (
    await c.query<{ eik: string; name: string; vat_number: string | null; today: string }>(
      `SELECT eik, name, vat_number,
              to_char((now() AT TIME ZONE 'Europe/Sofia')::date, 'YYYY-MM-DD') AS today
       FROM app.company WHERE id = app.current_company_id()`,
    )
  ).rows[0];
  const profile = await saftCompanyProfile(c);
  const period = (
    await c.query<{ id: string; fiscal_year_id: string }>(
      'SELECT id, fiscal_year_id FROM app.period WHERE $1::date BETWEEN start_date AND end_date',
      [from],
    )
  ).rows[0];
  if (!company || !profile || !period) {
    return {
      ok: false,
      issues: [
        {
          severity: 'error',
          code: 'no_period',
          message: `Фирмата няма период за ${pad(o.month)}.${o.year}.`,
        },
      ],
    };
  }
  const ownId = `10${company.eik}`;

  // --- Who is in the file, on which account, and on which side --------------------------
  // A balance is reported on the accounts kept by counterparty (needs_counterparty) and on
  // NRA groups 40/41; a VAT line that only carries the counterparty for the ledgers is not
  // a settlement with it (ADR-0057).
  // Pairs (counterparty, account) from the period's lines and from the period's VAT
  // documents (their settlement line may be in an earlier month: purchases enter the ledger
  // of a later month, ЗДДС чл. 72).
  // A customs document is settled with the customs (NRA's answers, v2, III.5: AccountID 458),
  // and its supplier is listed with the balance of the supplier account; a report of sales is
  // settled on the account of the turnover and lists nobody (ADR-0079).
  const docSettlement = `
    SELECT DISTINCT ON (d.id) d.id AS document_id, d.counterparty_id,
           coalesce(d.settlement_account_id, l.account_id) AS account_id,
           CASE WHEN d.settlement_account_id IS NULL THEN l.account_id
                WHEN d.counterparty_id IS NOT NULL THEN
                  (SELECT s.supplier_account_id FROM app.vat_setting s WHERE s.company_id = d.company_id)
           END AS party_account_id
    FROM app.vat_document d
    LEFT JOIN app.journal_line l ON l.entry_id = d.entry_id AND l.counterparty_id = d.counterparty_id
    WHERE d.id IN (SELECT r.document_id FROM app.vat_ledger_record r WHERE r.listed AND r.month = $1::date)
    ORDER BY d.id, l.amount DESC, l.line_no`;
  const pairs = await c.query<{
    counterparty_id: string;
    account_id: string;
    saft_code: string;
    opening: string;
    closing: string;
  }>(
    `WITH pairs AS (
       SELECT DISTINCT l.counterparty_id, l.account_id
       FROM app.journal_line l JOIN app.journal_entry e ON e.id = l.entry_id AND e.status = 'posted'
       JOIN app.account a ON a.id = l.account_id
       WHERE e.period_id = $2 AND NOT l.is_opening AND l.counterparty_id IS NOT NULL
         AND (a.needs_counterparty OR a.saft_account_code ~ '^4[01]')
       UNION
       SELECT counterparty_id, party_account_id FROM (${docSettlement}) s
       WHERE party_account_id IS NOT NULL)
     SELECT pr.counterparty_id, pr.account_id, a.saft_account_code AS saft_code,
            coalesce(sum(CASE l.side WHEN 'D' THEN l.amount ELSE -l.amount END)
                     FILTER (WHERE p.start_date < $1::date OR l.is_opening), 0)::text AS opening,
            coalesce(sum(CASE l.side WHEN 'D' THEN l.amount ELSE -l.amount END)
                     FILTER (WHERE p.start_date <= $1::date), 0)::text AS closing
     FROM pairs pr
     JOIN app.account a ON a.id = pr.account_id
     LEFT JOIN (app.journal_line l
                JOIN app.journal_entry e ON e.id = l.entry_id AND e.status = 'posted'
                JOIN app.period p ON p.id = e.period_id AND p.fiscal_year_id = $3)
       ON l.counterparty_id = pr.counterparty_id AND l.account_id = pr.account_id
     GROUP BY pr.counterparty_id, pr.account_id, a.saft_account_code`,
    [from, period.id, period.fiscal_year_id],
  );
  const customersInFile = new Set(
    (
      await c.query<{ id: string }>(
        `SELECT counterparty_id AS id FROM app.vat_document
         WHERE status = 'posted' AND direction = 'sale' AND ledger_month = $1::date
           AND counterparty_id IS NOT NULL`,
        [from],
      )
    ).rows.map((r) => r.id),
  );
  for (const p of pairs.rows) {
    if (p.saft_code.startsWith('41')) customersInFile.add(p.counterparty_id);
  }
  const docParties = await c.query<{ id: string }>(
    `SELECT DISTINCT d.counterparty_id AS id
     FROM app.vat_ledger_record r JOIN app.vat_document d ON d.id = r.document_id
     WHERE r.listed AND r.month = $1::date AND d.counterparty_id IS NOT NULL`,
    [from],
  );
  const partyIds = [
    ...new Set([...pairs.rows.map((p) => p.counterparty_id), ...docParties.rows.map((d) => d.id)]),
  ];
  const parties = new Map(
    (
      await c.query<PartyRow>(
        `SELECT id, name, eik, vat_number, country, address, city, related_party
         FROM app.counterparty WHERE id = ANY($1)`,
        [partyIds],
      )
    ).rows.map((p) => [p.id, p]),
  );
  const partyIdOf = new Map(
    [...parties.values()].map((p) => [
      p.id,
      saftPartyId({ id: p.id, eik: p.eik, vatNumber: p.vat_number, country: p.country }).value,
    ]),
  );
  const sideOf = new Map<string, SaftPartySide>();
  for (const p of pairs.rows) {
    sideOf.set(
      `${p.counterparty_id}|${p.account_id}`,
      saftPartySide(p.saft_code, customersInFile.has(p.counterparty_id)),
    );
  }
  /** CustomerID / SupplierID of a line (GL.28/29, SD.P.22/23): the other one is "0". */
  const idsOf = (counterpartyId: string | null, accountId: string) => {
    if (!counterpartyId) return null;
    const id = partyIdOf.get(counterpartyId);
    if (!id) return null;
    const side =
      sideOf.get(`${counterpartyId}|${accountId}`) ??
      (customersInFile.has(counterpartyId) ? 'customer' : 'supplier');
    return side === 'customer'
      ? { customerId: id, supplierId: '0' }
      : { customerId: '0', supplierId: id };
  };
  const own = { customerId: ownId, supplierId: ownId };
  /** A report of sales names the filer itself as the customer (order З-ЦУ-30-1247, IV.7). */
  const partyOf = (counterpartyId: string | null) => {
    if (!counterpartyId) {
      const street = [profile.street, profile.number].filter(Boolean).join(' ');
      return { id: ownId, name: company.name, street, city: profile.city, country: 'BG' };
    }
    const p = parties.get(counterpartyId);
    const id = partyIdOf.get(counterpartyId);
    return p && id
      ? { id, name: p.name, street: p.address, city: p.city ?? '', country: p.country }
      : null;
  };

  const write = async (s: string) => {
    await o.write(s);
  };

  // --- Header -------------------------------------------------------------------------
  await write(AUDIT_FILE_OPEN);
  await write(
    await saftHeaderXml(c, {
      keys: o.keys,
      companyId: o.companyId,
      software: o.software,
      version,
      from,
      to,
      kind: 'M',
    }),
  );

  // --- MasterFiles ----------------------------------------------------------------------
  await write(tagOpen('MasterFilesMonthly'));
  await write(tagOpen('GeneralLedgerAccounts'));
  const accounts = await c.query<{
    id: string;
    parent_id: string | null;
    code: string;
    name: string;
    is_active: boolean;
    saft_account_code: string | null;
    saft_account_type: SaftAccountType | null;
    opening: string;
    closing: string;
  }>(
    `SELECT a.id, a.parent_id, a.code, a.name, a.is_active, a.saft_account_code, a.saft_account_type,
            coalesce(sum(CASE l.side WHEN 'D' THEN l.amount ELSE -l.amount END)
                     FILTER (WHERE p.start_date < $1::date OR l.is_opening), 0)::text AS opening,
            coalesce(sum(CASE l.side WHEN 'D' THEN l.amount ELSE -l.amount END)
                     FILTER (WHERE p.start_date <= $1::date), 0)::text AS closing
     FROM app.account a
     LEFT JOIN (app.journal_line l
                JOIN app.journal_entry e ON e.id = l.entry_id AND e.status = 'posted'
                JOIN app.period p ON p.id = e.period_id AND p.fiscal_year_id = $2)
       ON l.account_id = a.id
     GROUP BY a.id
     ORDER BY a.code COLLATE "C"`,
    [from, period.fiscal_year_id],
  );
  // A group account carries the sum of its subtree (MF.GLA.1: every level of the chart).
  const byId = new Map(
    accounts.rows.map((a) => [
      a.id,
      { ...a, open: new Decimal(a.opening), close: new Decimal(a.closing) },
    ]),
  );
  for (const a of accounts.rows) {
    const own = new Decimal(a.opening);
    const ownClose = new Decimal(a.closing);
    if (own.isZero() && ownClose.isZero()) continue;
    let up = a.parent_id ? byId.get(a.parent_id) : undefined;
    for (let guard = 0; up && guard < 50; guard++) {
      up.open = up.open.plus(own);
      up.close = up.close.plus(ownClose);
      up = up.parent_id ? byId.get(up.parent_id) : undefined;
    }
  }
  for (const a of byId.values()) {
    if (!a.saft_account_code || !a.saft_account_type) continue;
    if (!a.is_active && a.open.isZero() && a.close.isZero()) continue;
    await write(
      glAccountXml({
        saftCode: a.saft_account_code,
        code: a.code,
        name: a.name,
        type: a.saft_account_type,
        opening: a.open,
        closing: a.close,
      }),
    );
  }
  await write(tagClose('GeneralLedgerAccounts'));

  let customers = 0;
  let suppliers = 0;
  for (const side of ['customer', 'supplier'] as const) {
    const tag = side === 'customer' ? 'Customers' : 'Suppliers';
    await write(tagOpen(tag));
    let n = 0;
    const rows = pairs.rows
      .filter((p) => sideOf.get(`${p.counterparty_id}|${p.account_id}`) === side)
      .sort((x, y) => {
        const a = parties.get(x.counterparty_id)?.name ?? '';
        const b = parties.get(y.counterparty_id)?.name ?? '';
        return compareNames(a, b) || x.saft_code.localeCompare(y.saft_code);
      });
    for (const pr of rows) {
      const p = parties.get(pr.counterparty_id);
      const id = partyIdOf.get(pr.counterparty_id);
      if (!p || !id) continue;
      const party: SaftParty = {
        partyId: id,
        name: p.name,
        eik: p.eik,
        vatNumber: p.vat_number,
        street: p.address,
        city: p.city ?? '',
        country: p.country,
        relatedParty: p.related_party,
        saftCode: pr.saft_code,
        opening: pr.opening,
        closing: pr.closing,
      };
      await write(partyXml(side, party, from));
      n++;
    }
    if (n === 0) await write(placeholderPartyXml(side));
    if (side === 'customer') customers = n;
    else suppliers = n;
    await write(tagClose(tag));
  }

  // Tax table: the VAT codes of the period's documents and the "not applicable" pair.
  const treatments = await c.query<{
    book: VatDirection;
    treatment: VatTreatment;
    basis: VatChargeBasis | null;
    rateKey: string | null;
  }>(
    `SELECT DISTINCT r.book, dl.treatment, d.charge_basis AS basis, dl.rate_key AS "rateKey"
     FROM app.vat_ledger_record r JOIN app.vat_document d ON d.id = r.document_id
     JOIN app.vat_document_line dl ON dl.document_id = d.id
     WHERE r.listed AND r.month = $1::date`,
    [from],
  );
  const vatCodes = [...new Set(treatments.rows.map(saftVatTaxCode))];
  const nomTax = await c.query<{ code: string; name: string; attrs: Record<string, string> }>(
    `SELECT code, name, attrs FROM app.saft_nomenclature
     WHERE version = $1 AND kind = 'tax' AND code = ANY($2)`,
    [version, vatCodes],
  );
  const taxCodes: SaftTaxCode[] = [
    {
      taxType: SAFT_NO_TAX_TYPE,
      taxTypeName: 'Неприложим вид данък',
      code: SAFT_NO_TAX_CODE,
      name: 'Неприложим код на данък',
      rate: null,
    },
    ...nomTax.rows.map((t) => ({
      taxType: t.attrs.taxType ?? t.code.slice(0, 3),
      taxTypeName: t.attrs.taxTypeName ?? '',
      code: t.code,
      name: t.name,
      rate: t.attrs.rate ?? null,
    })),
  ];
  await write(taxTableXml(taxCodes));

  // Units and products: the company's stock items (Приложение № 3, III.1: all of them).
  const items = await c.query<{
    code: string;
    name: string;
    product_group: string | null;
    commodity_code: string;
    uom_code: string;
    uom_name: string | null;
  }>(
    `SELECT i.code, i.name, i.product_group, i.commodity_code, i.uom_code,
            (SELECT n.name FROM app.saft_nomenclature n
             WHERE n.version = $1 AND n.kind = 'uom' AND n.code = i.uom_code) AS uom_name
     FROM app.stock_item i ORDER BY i.code COLLATE "C"`,
    [version],
  );
  const method = (await c.query<{ method: string }>('SELECT method FROM app.stock_setting')).rows[0]
    ?.method;
  const units = new Map(items.rows.map((i) => [i.uom_code, i.uom_name ?? i.uom_code]));
  if (units.size === 0) units.set('H87', 'бройка');
  await write(uomTableXml([...units.entries()].map(([code, name]) => ({ code, name }))));
  await write(tagOpen('Products'));
  for (const i of items.rows) {
    await write(
      productXml({
        code: i.code,
        name: i.name,
        group: i.product_group,
        commodityCode: i.commodity_code,
        uom: i.uom_code,
        valuation: method === 'fifo' ? 'FIFO' : method ? 'Average cost' : null,
      }),
    );
  }
  if (items.rows.length === 0) await write(productXml(SAFT_PLACEHOLDER_PRODUCT));
  await write(tagClose('Products'));
  await write(tagClose('MasterFilesMonthly'));

  // --- GeneralLedgerEntries ---------------------------------------------------------------
  const glTotals = (
    await c.query<{ n: number; d: string; c: string }>(
      `SELECT count(DISTINCT e.id)::int AS n,
              coalesce(sum(l.amount) FILTER (WHERE l.side = 'D'), 0)::text AS d,
              coalesce(sum(l.amount) FILTER (WHERE l.side = 'C'), 0)::text AS c
       FROM app.journal_entry e JOIN app.journal_line l ON l.entry_id = e.id AND NOT l.is_opening
       WHERE e.period_id = $1 AND e.status = 'posted'`,
      [period.id],
    )
  ).rows[0] ?? { n: 0, d: '0', c: '0' };
  await write(glEntriesOpen(glTotals.n, glTotals.d, glTotals.c));

  type LineRow = {
    entry_id: string;
    number: number;
    entry_date: string;
    created: string;
    entry_description: string;
    line_no: number;
    account_id: string;
    code: string;
    saft_code: string;
    side: 'D' | 'C';
    amount: string;
    description: string | null;
    doc_currency: string | null;
    doc_amount: string | null;
    counterparty_id: string | null;
    document_number: string | null;
    document_date: string | null;
  };
  /** Pages of whole entries, by number, each with its non-opening lines. */
  async function* entryPages(onlyMoney: boolean) {
    let after = 0;
    for (;;) {
      const ids = await c.query<{ id: string; number: number }>(
        `SELECT e.id, e.number FROM app.journal_entry e
         WHERE e.period_id = $1 AND e.status = 'posted' AND e.number > $2
           AND EXISTS (SELECT 1 FROM app.journal_line l JOIN app.account a ON a.id = l.account_id
                       WHERE l.entry_id = e.id AND NOT l.is_opening
                         AND (NOT $4 OR a.saft_account_code LIKE '50%'))
         ORDER BY e.number LIMIT $3`,
        [period?.id, after, PAGE, onlyMoney],
      );
      if (ids.rows.length === 0) return;
      after = ids.rows[ids.rows.length - 1]?.number ?? after;
      const lines = await c.query<LineRow>(
        `SELECT e.id AS entry_id, e.number, to_char(e.entry_date, 'YYYY-MM-DD') AS entry_date,
                to_char((e.created_at AT TIME ZONE 'Europe/Sofia')::date, 'YYYY-MM-DD') AS created,
                e.description AS entry_description, l.line_no, l.account_id, a.code,
                a.saft_account_code AS saft_code, l.side, l.amount::text, l.description,
                l.doc_currency, l.doc_amount::text, l.counterparty_id, l.document_number,
                to_char(l.document_date, 'YYYY-MM-DD') AS document_date
         FROM app.journal_entry e
         JOIN app.journal_line l ON l.entry_id = e.id AND NOT l.is_opening
         JOIN app.account a ON a.id = l.account_id
         WHERE e.id = ANY($1)
         ORDER BY e.number, l.line_no`,
        [ids.rows.map((r) => r.id)],
      );
      const grouped = new Map<string, LineRow[]>();
      for (const l of lines.rows) grouped.set(l.entry_id, [...(grouped.get(l.entry_id) ?? []), l]);
      yield [...grouped.values()];
    }
  }
  /** The entry's counterparty (GL.19/20): its first line that has one. */
  const entryIds = (ls: LineRow[]) => {
    for (const l of ls) {
      const ids = idsOf(l.counterparty_id, l.account_id);
      if (ids) return ids;
    }
    return own;
  };

  let entries = 0;
  for await (const page of entryPages(false)) {
    for (const ls of page) {
      const first = ls[0];
      if (!first) continue;
      const tIds = entryIds(ls);
      // GL.12: the date of the document the entry is based on, else the entry date.
      const docDate = ls.find((l) => l.document_date)?.document_date ?? first.entry_date;
      await write(
        transactionXml({
          id: String(first.number),
          period: o.month,
          year: o.year,
          date: docDate,
          systemDate: first.created,
          postingDate: first.entry_date,
          description: first.entry_description,
          ...tIds,
          lines: ls.map((l) => ({
            recordId: String(l.line_no),
            saftCode: l.saft_code,
            accountCode: l.code,
            documentNumber: l.document_number,
            ...(idsOf(l.counterparty_id, l.account_id) ?? tIds),
            description: l.description ?? '',
            side: l.side,
            amount: l.amount,
            currency: l.doc_currency && l.doc_currency !== 'EUR' ? l.doc_currency : null,
            currencyAmount: l.doc_amount,
          })),
        }),
      );
      entries++;
    }
  }
  if (entries === 0) await write(placeholderTransactionXml(o.month, o.year));
  await write(GL_ENTRIES_CLOSE);

  // --- SourceDocuments: SalesInvoices, Payments, PurchaseInvoices (XSD order) -------------
  await write(tagOpen('SourceDocumentsMonthly'));

  const invoiceSection = async (direction: 'sale' | 'purchase') => {
    const tag = direction === 'sale' ? 'SalesInvoices' : 'PurchaseInvoices';
    const t = (
      await c.query<{ n: number; d: string; c: string }>(
        `SELECT count(DISTINCT (r.document_id, r.is_annulment))::int AS n,
                coalesce(sum(dl.net_amount) FILTER (WHERE r.sign > 0), 0)::text AS d,
                coalesce(sum(dl.net_amount) FILTER (WHERE r.sign < 0), 0)::text AS c
         FROM app.vat_ledger_record r JOIN app.vat_document_line dl ON dl.document_id = r.document_id
         WHERE r.listed AND r.book = $1 AND r.month = $2::date`,
        [direction, from],
      )
    ).rows[0] ?? { n: 0, d: '0', c: '0' };
    await write(sectionOpen(tag, t.n, t.d, t.c));
    const sortKey = `to_char(d.tax_event_date, 'YYYY-MM-DD') || d.number || d.id || r.is_annulment`;
    let after = '';
    let n = 0;
    for (;;) {
      const docs = await c.query<{
        id: string;
        sort_key: string;
        number: string;
        kind: VatDocumentKind;
        basis: VatChargeBasis | null;
        sign: LedgerSign;
        issue_date: string;
        tax_event_date: string;
        entry_date: string;
        entry_number: number;
        counterparty_id: string | null;
        settlement_account: string | null;
        settlement_saft: string | null;
      }>(
        `SELECT d.id, ${sortKey} AS sort_key,
                d.number, d.kind, d.charge_basis AS basis, r.sign,
                to_char(d.issue_date, 'YYYY-MM-DD') AS issue_date,
                to_char(d.tax_event_date, 'YYYY-MM-DD') AS tax_event_date,
                to_char(e.entry_date, 'YYYY-MM-DD') AS entry_date, e.number AS entry_number,
                d.counterparty_id, s.account_id AS settlement_account,
                a.saft_account_code AS settlement_saft
         FROM app.vat_ledger_record r
         JOIN app.vat_document d ON d.id = r.document_id
         -- A protocol in the sales: the entry of the self-charged VAT.
         JOIN app.journal_entry e ON e.id = CASE WHEN d.charge_basis IS NOT NULL AND r.book = 'sale'
                                                 THEN r.vat_entry_ids[1] ELSE r.entry_id END
         LEFT JOIN (${docSettlement}) s ON s.document_id = d.id
         LEFT JOIN app.account a ON a.id = s.account_id
         WHERE r.listed AND r.book = $2 AND r.month = $1::date AND ${sortKey} > $3
         ORDER BY sort_key LIMIT $4`,
        [from, direction, after, PAGE],
      );
      if (docs.rows.length === 0) break;
      after = docs.rows[docs.rows.length - 1]?.sort_key ?? after;
      const lines = await c.query<{
        document_id: string;
        line_no: number;
        saft_code: string;
        description: string;
        net_amount: string;
        vat_amount: string;
        treatment: VatTreatment;
        rate_key: string | null;
        rate_percent: string | null;
      }>(
        `SELECT dl.document_id, dl.line_no, a.saft_account_code AS saft_code, dl.description,
                dl.net_amount::text, dl.vat_amount::text, dl.treatment, dl.rate_key, dl.rate_percent::text
         FROM app.vat_document_line dl JOIN app.account a ON a.id = dl.account_id
         WHERE dl.document_id = ANY($1) ORDER BY dl.document_id, dl.line_no`,
        [docs.rows.map((d) => d.id)],
      );
      for (const d of docs.rows) {
        const party = partyOf(d.counterparty_id);
        if (!party) continue;
        await write(
          invoiceXml({
            number: d.number,
            direction,
            kind: d.kind,
            sign: d.sign,
            party,
            saftCode: d.settlement_saft ?? '',
            period: o.month,
            year: o.year,
            issueDate: d.issue_date,
            taxPointDate: d.tax_event_date,
            postingDate: d.entry_date,
            transactionId: String(d.entry_number),
            lines: lines.rows
              .filter((l) => l.document_id === d.id)
              .map((l) => ({
                lineNo: l.line_no,
                saftCode: l.saft_code,
                description: l.description,
                net: l.net_amount,
                vat: l.vat_amount,
                taxCode: saftVatTaxCode({
                  book: direction,
                  treatment: l.treatment,
                  basis: d.basis,
                  rateKey: l.rate_key,
                }),
                ratePercent: l.rate_percent,
              })),
          }),
        );
        n++;
      }
    }
    if (n === 0) await write(placeholderInvoiceXml(direction));
    await write(sectionClose(tag));
    return { count: t.n, debit: new Decimal(t.d).toFixed(2), credit: new Decimal(t.c).toFixed(2) };
  };

  const sales = await invoiceSection('sale');

  // Payments: the period's entries that move money (NRA group 50), one line per money line.
  const payTotals = (
    await c.query<{ n: number; d: string; c: string }>(
      `SELECT count(*)::int AS n,
              coalesce(sum(l.amount) FILTER (WHERE l.side = 'D'), 0)::text AS d,
              coalesce(sum(l.amount) FILTER (WHERE l.side = 'C'), 0)::text AS c
       FROM app.journal_entry e
       JOIN app.journal_line l ON l.entry_id = e.id AND NOT l.is_opening
       JOIN app.account a ON a.id = l.account_id AND a.saft_account_code LIKE '50%'
       WHERE e.period_id = $1 AND e.status = 'posted'`,
      [period.id],
    )
  ).rows[0] ?? { n: 0, d: '0', c: '0' };
  await write(sectionOpen('Payments', payTotals.n, payTotals.d, payTotals.c));
  let payments = 0;
  for await (const page of entryPages(true)) {
    for (const ls of page) {
      const first = ls[0];
      if (!first) continue;
      const money = ls.filter((l) => isSaftMoneyAccount(l.saft_code));
      if (money.length === 0) continue;
      const tIds = entryIds(ls);
      const doc = ls.find((l) => l.document_number)?.document_number ?? null;
      await write(
        paymentXml({
          ref: String(first.number),
          period: o.month,
          year: o.year,
          transactionId: String(first.number),
          date: first.entry_date,
          method: money.some((l) => isSaftCashAccount(l.saft_code))
            ? SAFT_PAYMENT_CASH
            : SAFT_PAYMENT_NONCASH,
          description: first.entry_description,
          lines: money.map((l, i) => ({
            lineNo: i + 1,
            saftCode: l.saft_code,
            documentNumber: l.document_number ?? doc,
            ...(idsOf(l.counterparty_id, l.account_id) ?? tIds),
            description: l.description ?? '',
            indicator: l.side,
            amount: l.amount,
          })),
        }),
      );
      payments++;
    }
  }
  if (payments === 0) await write(placeholderPaymentXml());
  await write(sectionClose('Payments'));

  const purchases = await invoiceSection('purchase');
  await write(tagClose('SourceDocumentsMonthly'));
  await write(AUDIT_FILE_CLOSE);

  return {
    ok: true,
    summary: {
      fileName: saftMonthlyFileName(company.eik, o.year, o.month),
      version,
      entries,
      glDebit: new Decimal(glTotals.d).toFixed(2),
      glCredit: new Decimal(glTotals.c).toFixed(2),
      sales,
      purchases,
      payments: {
        count: payTotals.n,
        debit: new Decimal(payTotals.d).toFixed(2),
        credit: new Decimal(payTotals.c).toFixed(2),
      },
      customers,
      suppliers,
    },
  };
}
