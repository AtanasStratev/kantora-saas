/**
 * Reconciliation of the monthly SAF-T files with the books (phase 8 step 10, ADR-0062).
 * A company with October to December of business that covers what the monthly test does not: every
 * sales treatment the ledger has a column for that a small office meets (20 %, 9 %, 0 % ВОД,
 * exempt), purchases with full, partial and no credit, a purchase entered in the ledger of a
 * later month (ЗДДС чл. 72), debit and credit notes on both sides, a correction entry, a
 * foreign-currency bank line and a supplier from another member state. The months with a
 * file (from 01.11.2026, when the NRA nomenclatures apply) are written and read back; what the file says must equal the trial balance, the
 * analytic report by counterparty and the VAT ledgers (saftReconcileMonthly), the months
 * must chain (closing = next opening) and add up to the trial balance of the year.
 * All identifiers are fictitious ('9999…', the DE number has no meaning).
 */
import { randomBytes, randomUUID } from 'node:crypto';
import Decimal from 'decimal.js';
import pg from 'pg';
import {
  parseXml,
  saftFigures,
  saftPartyId,
  saftReconcileMonthly,
  type SaftBooks,
  type SaftFigures,
} from '@kantora/domain';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { analyticReport } from './analytic-reports';
import { createBankAccount } from './bank-accounts';
import { parseFieldKeys } from './field-crypto';
import { journalList, trialBalance } from './reports';
import { checkSaftXml } from './saft-check';
import { setAccountSaft } from './saft-mapping';
import {
  saveSaftCompanyProfile,
  setCounterpartySaft,
  writeSaftMonthly,
  type SaftCompanyProfile,
} from './saft-monthly';
import { withTenant, withUser, type TenantContext } from './tenant';
import { postVatDocument, saveCompanyVatNumber, saveVatSettings, vatLedger } from './vat';

const admin = new pg.Pool({ connectionString: process.env.DATABASE_URL });
const app = new pg.Pool({ connectionString: process.env.APP_DATABASE_URL });
const key = () => randomBytes(32).toString('base64');
const keys = parseFieldKeys(`v1:${key()}`, 'v1', key());
const YEAR = new Date().getFullYear();
const day = (m: number, d: number) =>
  `${YEAR}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
const iban = (bban: string) => {
  let r = 0;
  for (const ch of `${bban}BG00`) {
    const n = ch >= 'A' ? String(ch.charCodeAt(0) - 55) : ch;
    for (const d of n) r = (r * 10 + Number(d)) % 97;
  }
  return `BG${String(98 - r).padStart(2, '0')}${bban}`;
};
const EIK = `9999${String(Date.now()).slice(-5)}`;

type Ctx = TenantContext & { companyId: string };
let owner: Ctx;
const acc: Record<string, string> = {};
const cp: Record<'s1' | 's2' | 'c1' | 'c2', string> = { s1: '', s2: '', c1: '', c2: '' };
let periods: Record<number, string> = {};

const PROFILE: SaftCompanyProfile = {
  street: 'ул. Тестова',
  number: '1',
  city: 'София',
  postalCode: '1000',
  region: 'BG-22',
  contactFirstName: 'Мария',
  contactLastName: 'Тестова',
  contactPhone: '0888000000',
  contactEmail: 'test@test.local',
  groupStatus: '5',
  parentNameBg: null,
  parentEikBg: null,
  parentNameForeign: null,
  parentNameForeignLatin: null,
  parentCountry: null,
};

async function company(name: string): Promise<Ctx> {
  const userId = randomUUID();
  await admin.query(
    'INSERT INTO auth."user" (id, name, email, "emailVerified") VALUES ($1, $2, $3, true)',
    [userId, 'Т', `${userId}@test.local`],
  );
  const officeId = await withUser(
    app,
    userId,
    async (c) =>
      (await c.query<{ id: string }>(`SELECT app.register_office($1) AS id`, [name])).rows[0]!.id,
  );
  const companyId = await withTenant(
    app,
    { userId, officeId },
    async (c) =>
      (await c.query<{ id: string }>(`SELECT app.create_company($1) AS id`, [name])).rows[0]!.id,
  );
  return { userId, officeId, companyId };
}

type L = {
  code: string;
  side: 'D' | 'C';
  amount: string;
  cp?: string;
  doc?: string;
  cur?: [string, string];
};
async function entry(month: number, d: number, description: string, lines: L[]) {
  await withTenant(app, owner, async (c) => {
    const id = (
      await c.query<{ id: string }>(
        `INSERT INTO app.journal_entry (office_id, company_id, period_id, entry_date, description, created_by)
         VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
        [owner.officeId, owner.companyId, periods[month], day(month, d), description, owner.userId],
      )
    ).rows[0]!.id;
    let n = 0;
    for (const l of lines) {
      await c.query(
        `INSERT INTO app.journal_line (office_id, company_id, entry_id, line_no, account_id, side, amount,
                                       counterparty_id, document_number, document_date,
                                       doc_currency, doc_amount, fx_rate)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
        [
          owner.officeId,
          owner.companyId,
          id,
          ++n,
          acc[l.code],
          l.side,
          l.amount,
          l.cp ?? null,
          l.doc ?? null,
          l.doc ? day(month, d) : null,
          l.cur?.[0] ?? null,
          l.cur?.[1] ?? null,
          l.cur ? new Decimal(l.amount).div(l.cur[1]).toFixed(10) : null,
        ],
      );
    }
    await c.query(`UPDATE app.journal_entry SET status = 'posted' WHERE id = $1`, [id]);
  });
}

type Treatment = Parameters<typeof postVatDocument>[2]['lines'][number]['treatment'];
const RATE_OF: Partial<Record<Treatment, string | null>> = {
  domestic_20: 'vat_rate_standard',
  domestic_9: 'vat_rate_reduced_9',
  zero_icd: 'vat_rate_zero',
  exempt: null,
};
const vl = (code: string, net: string, vat: string, treatment: Treatment, rateKey?: string) => ({
  accountId: acc[code]!,
  description: `Ред ${code}`,
  net,
  treatment,
  rateKey: rateKey ?? (treatment in RATE_OF ? (RATE_OF[treatment] ?? null) : 'vat_rate_standard'),
  vat,
});
async function doc(d: {
  direction: 'sale' | 'purchase';
  kind: 'invoice' | 'debit_note' | 'credit_note';
  number: string;
  party: keyof typeof cp;
  date: string;
  ledgerMonth?: string;
  related?: string | null;
  lines: ReturnType<typeof vl>[];
}) {
  const r = await postVatDocument(app, owner, {
    direction: d.direction,
    kind: d.kind,
    number: d.number,
    counterpartyId: cp[d.party],
    issueDate: d.date,
    taxEventDate: d.date,
    relatedId: d.related ?? null,
    ...(d.ledgerMonth ? { ledgerMonth: d.ledgerMonth } : {}),
    lines: d.lines,
  });
  if (!r.ok) throw new Error(`${d.number}: ${r.problems.join(' ')}`);
  return r.documentId;
}

async function monthFile(month: number) {
  let xml = '';
  const r = await withTenant(app, owner, (c) =>
    writeSaftMonthly(c, {
      year: YEAR,
      month,
      keys,
      companyId: owner.companyId,
      software: { company: 'Кантора', id: 'Кантора', version: 'test' },
      write: (s) => {
        xml += s;
      },
    }),
  );
  if (!r.ok) throw new Error(r.issues.map((i) => i.message).join(' '));
  const parsed = parseXml(xml);
  if (!parsed.ok) throw new Error(parsed.error);
  return { xml, version: r.summary.version, figures: saftFigures(parsed.root) };
}

/** The same month as the REPORTS show it: trial balance, analytic report, VAT ledgers. */
async function booksOf(month: number): Promise<SaftBooks> {
  const p = periods[month]!;
  const meta = await withTenant(app, owner, async (c) => ({
    accounts: (
      await c.query<{ id: string; code: string; saft: string | null; by_cp: boolean }>(
        `SELECT id, code, saft_account_code AS saft,
                (needs_counterparty OR coalesce(saft_account_code, '') ~ '^4[01]') AS by_cp
         FROM app.account`,
      )
    ).rows,
    parties: (
      await c.query<{ id: string; eik: string | null; vat_number: string | null; country: string }>(
        'SELECT id, eik, vat_number, country FROM app.counterparty',
      )
    ).rows,
  }));
  const saftOf = new Map(meta.accounts.map((a) => [a.id, a.saft]));
  const partyId = new Map(
    meta.parties.map((x) => [
      x.id,
      saftPartyId({ id: x.id, eik: x.eik, vatNumber: x.vat_number, country: x.country.trim() })
        .value,
    ]),
  );
  const tb = await trialBalance(app, owner, p, month, month);
  const parties: SaftBooks['parties'] = [];
  for (const a of meta.accounts.filter((x) => x.by_cp)) {
    const r = await analyticReport(app, owner, a.id, 'counterparty', p, month, month);
    expect(r.reconciled, `analytic ${a.code}`).toBe(true);
    for (const row of r.rows) {
      if (!row.counterparty_id) continue;
      parties.push({ key: `${partyId.get(row.counterparty_id)}|${a.saft}`, ...row });
    }
  }
  const sl = await vatLedger(app, owner, p, 'sales');
  const pl = await vatLedger(app, owner, p, 'purchases');
  return {
    entries: (await journalList(app, owner, p)).length,
    accounts: tb.rows.map((r) => ({
      code: r.code,
      saftCode: saftOf.get(r.account_id) ?? null,
      opening: new Decimal(r.od).minus(r.oc).toFixed(2),
      debit: r.td,
      credit: r.tc,
      closing: new Decimal(r.cd).minus(r.cc).toFixed(2),
    })),
    parties,
    sales: { records: sl.records.length, totals: sl.totals },
    purchases: { records: pl.records.length, totals: pl.totals },
  };
}

beforeAll(async () => {
  owner = await company('SAF-T равняване');
  await withTenant(app, owner, async (c) => {
    await c.query(`UPDATE app.company SET eik = $2 WHERE id = $1`, [owner.companyId, EIK]);
    for (const [code, saft, type, needs] of [
      ['101', '101', 'Passive', false],
      ['401', '401', 'Bifunctional', true],
      ['411', '411', 'Bifunctional', true],
      ['4531', '4531', 'Bifunctional', false],
      ['4532', '4532', 'Bifunctional', false],
      ['501', '501', 'Active', false],
      ['503', '503', 'Active', false],
      ['601', '60101', 'Active', false],
      ['602', '60201', 'Active', false],
      ['702', '702', 'Passive', false],
      ['703', '703', 'Passive', false],
    ] as const) {
      acc[code] = (
        await c.query<{ id: string }>(
          `INSERT INTO app.account (office_id, company_id, code, name, needs_counterparty, needs_document)
           VALUES ($1, $2, $3, $4, $5, $5) RETURNING id`,
          [owner.officeId, owner.companyId, code, `Сметка ${code}`, needs],
        )
      ).rows[0]!.id;
      await setAccountSaft(c, acc[code]!, saft, type);
    }
    for (const [k, name, eik, vat, country, city] of [
      ['s1', 'Доставчик Едно ООД', '999900031', 'BG999900031', 'BG', 'Пловдив'],
      ['s2', 'Lieferant GmbH', null, 'DE999999999', 'DE', 'Berlin'],
      ['c1', 'Клиент Едно ЕООД', '999900032', 'BG999900032', 'BG', 'Варна'],
      ['c2', 'Kunde AG', null, 'DE999999998', 'DE', 'München'],
    ] as const) {
      cp[k] = (
        await c.query<{ id: string }>(
          `INSERT INTO app.counterparty (office_id, company_id, name, eik, vat_number, country, address)
           VALUES ($1, $2, $3, $4, $5, $6, 'ул. Друга 2') RETURNING id`,
          [owner.officeId, owner.companyId, name, eik, vat, country],
        )
      ).rows[0]!.id;
      await setCounterpartySaft(c, cp[k], city, false);
    }
    periods = Object.fromEntries(
      (await c.query<{ id: string; month: number }>('SELECT id, month FROM app.period')).rows.map(
        (p) => [p.month, p.id],
      ),
    );
    await saveSaftCompanyProfile(c, PROFILE);
  });
  await saveCompanyVatNumber(app, owner, `BG${EIK}`);
  await saveVatSettings(app, owner, {
    inputVatAccountId: acc['4531']!,
    outputVatAccountId: acc['4532']!,
    supplierAccountId: acc['401']!,
    customerAccountId: acc['411']!,
  });
  const bank = await createBankAccount(app, owner, keys, {
    name: 'Основна',
    bankName: 'Тестова банка',
    iban: iban('TEST00000000000003'),
    currency: 'EUR',
    accountId: acc['503']!,
  });
  if (!bank.ok) throw new Error(bank.error);

  // October (before the first file, NRA nomenclatures from 01.11.2026): capital, a purchase
  // and its payment; they are the opening balances of November.
  await entry(10, 2, 'Внасяне на капитал', [
    { code: '503', side: 'D', amount: '5000.00' },
    { code: '101', side: 'C', amount: '5000.00' },
  ]);
  const p1 = await doc({
    direction: 'purchase',
    kind: 'invoice',
    number: '0000001001',
    party: 's1',
    date: day(10, 10),
    lines: [vl('601', '1000.00', '200.00', 'full_credit')],
  });
  await entry(10, 25, 'Плащане на доставчик', [
    { code: '401', side: 'D', amount: '1000.00', cp: cp.s1, doc: '0000001001' },
    { code: '503', side: 'C', amount: '1000.00' },
  ]);

  // November: a sale at 20 % with an exempt line, an ICD at 0 %, partial and no credit in one
  // purchase, a purchase for the December ledger, cash in and its correction.
  const i1 = await doc({
    direction: 'sale',
    kind: 'invoice',
    number: '0000000001',
    party: 'c1',
    date: day(11, 3),
    lines: [vl('703', '2000.00', '400.00', 'domestic_20'), vl('703', '300.00', '0', 'exempt')],
  });
  await doc({
    direction: 'sale',
    kind: 'invoice',
    number: '0000000002',
    party: 'c2',
    date: day(11, 6),
    lines: [vl('702', '500.00', '0.00', 'zero_icd')],
  });
  await doc({
    direction: 'purchase',
    kind: 'invoice',
    number: '0000001002',
    party: 's1',
    date: day(11, 8),
    lines: [
      vl('602', '400.00', '80.00', 'partial_credit'),
      vl('602', '100.00', '20.00', 'no_credit'),
    ],
  });
  await doc({
    direction: 'purchase',
    kind: 'invoice',
    number: 'DE-2001',
    party: 's2',
    date: day(11, 26),
    ledgerMonth: day(12, 1),
    lines: [vl('601', '200.00', '18.00', 'full_credit', 'vat_rate_reduced_9')],
  });
  await entry(11, 20, 'Получено в брой', [
    { code: '501', side: 'D', amount: '1000.00' },
    { code: '411', side: 'C', amount: '1000.00', cp: cp.c1, doc: '0000000001' },
  ]);
  await entry(11, 21, 'Корекция на касово постъпление', [
    { code: '411', side: 'D', amount: '50.00', cp: cp.c1, doc: '0000000001' },
    { code: '501', side: 'C', amount: '50.00' },
  ]);

  // December: a debit note at 9 % and a credit note on the sale, a credit note on the October
  // purchase, money in from the ICD customer in USD, the DE supplier paid.
  await doc({
    direction: 'sale',
    kind: 'debit_note',
    number: '0000000003',
    party: 'c1',
    date: day(12, 2),
    related: i1,
    lines: [vl('703', '100.00', '9.00', 'domestic_9')],
  });
  await doc({
    direction: 'sale',
    kind: 'credit_note',
    number: '0000000004',
    party: 'c1',
    date: day(12, 3),
    related: i1,
    lines: [vl('703', '200.00', '40.00', 'domestic_20')],
  });
  await doc({
    direction: 'purchase',
    kind: 'credit_note',
    number: '0000001003',
    party: 's1',
    date: day(12, 4),
    related: p1,
    lines: [vl('601', '100.00', '20.00', 'full_credit')],
  });
  await entry(12, 15, 'Получено от клиент в ЕС', [
    { code: '503', side: 'D', amount: '500.00', cur: ['USD', '540.00'] },
    { code: '411', side: 'C', amount: '500.00', cp: cp.c2, doc: '0000000002' },
  ]);
  await entry(12, 20, 'Плащане на доставчик в ЕС', [
    { code: '401', side: 'D', amount: '218.00', cp: cp.s2, doc: 'DE-2001' },
    { code: '503', side: 'C', amount: '218.00' },
  ]);
});

afterAll(async () => {
  await Promise.all([admin.end(), app.end()]);
});

describe('the SAF-T monthly files reconcile with the books (ADR-0062)', () => {
  // The months a file can be written for: the NRA nomenclatures apply from 01.11.2026.
  const MONTHS = [11, 12];
  const files: Record<number, { xml: string; version: string; figures: SaftFigures }> = {};

  it('every month: the file equals the trial balance, the analytic report and the VAT ledgers', async () => {
    for (const m of MONTHS) {
      files[m] = await monthFile(m);
      expect(saftReconcileMonthly(files[m]!.figures, await booksOf(m)), `месец ${m}`).toEqual([]);
    }
    // The fixture did reach the cases it is for.
    const [nov, dec] = [files[11]!.figures, files[12]!.figures];
    expect([...nov.sales.byCode.keys()].sort()).toEqual(['100211', '100215', '100219']);
    expect([...nov.purchases.byCode.keys()].sort()).toEqual(['100330', '100332']);
    expect(nov.purchases.count).toBe(1); // the DE purchase is in December's ledger
    expect(dec.purchases.count).toBe(2);
    // DE 200 + 18 at 9 %, less the credit note 100 + 20.
    expect(dec.purchases.byCode.get('100331')?.base.toFixed(2)).toBe('100.00');
    expect(dec.purchases.byCode.get('100331')?.vat.toFixed(2)).toBe('-2.00');
    expect(dec.sales.byCode.get('100213')?.base.toFixed(2)).toBe('100.00');
    expect(dec.sales.byCode.get('100211')?.base.toFixed(2)).toBe('-200.00');
    expect(dec.parties.has('11DE999999998|411')).toBe(true);
    expect(dec.parties.has('11DE999999999|401')).toBe(true);
    // October is in the opening balances: the supplier still owed 200 at 01.11.
    expect(nov.accounts.get('401')?.opening.toFixed(2)).toBe('-200.00');
  });

  it('the months chain: each closing balance is the next opening, for accounts and parties', () => {
    const [a, b] = [files[11]!.figures, files[12]!.figures];
    for (const [code, v] of a.accounts) {
      expect(b.accounts.get(code)?.opening.toFixed(2) ?? '0.00', code).toBe(v.closing.toFixed(2));
    }
    for (const [k, v] of a.parties) {
      const next = b.parties.get(k);
      if (next) expect(next.opening.toFixed(2), k).toBe(v.closing.toFixed(2));
    }
  });

  it('the files add up to the trial balance of their months and close as the year', async () => {
    const tb = await trialBalance(app, owner, periods[11]!, 11, 12);
    const sum = (k: 'debit' | 'credit') =>
      MONTHS.reduce((s, m) => s.plus(files[m]!.figures.gl[k]), new Decimal(0)).toFixed(2);
    expect(sum('debit')).toBe(new Decimal(tb.totals.td).toFixed(2));
    expect(sum('credit')).toBe(new Decimal(tb.totals.tc).toFixed(2));
    const year = await trialBalance(app, owner, periods[1]!, 1, 12);
    const dec = files[12]!.figures.accounts;
    for (const r of year.rows) {
      const close = new Decimal(r.cd).minus(r.cc);
      expect(dec.get(r.code)?.closing.toFixed(2), r.code).toBe(close.toFixed(2));
    }
  });

  it('a changed amount in the file or in the books is caught, and named', async () => {
    const { xml } = files[12]!;
    const changed = xml.replace(
      '<nsSAFT:Amount>218.00</nsSAFT:Amount>',
      '<nsSAFT:Amount>219.00</nsSAFT:Amount>',
    );
    expect(changed).not.toBe(xml);
    const parsed = parseXml(changed);
    if (!parsed.ok) throw new Error(parsed.error);
    const books = await booksOf(12);
    const found = saftReconcileMonthly(saftFigures(parsed.root), books).map((d) => d.what);
    expect(found).toContain('Сметка 401: оборот дебит');
    // The declared total is unchanged: header against lines is the check's rule GL.2 (ADR-0060).

    const party = books.parties.find((p) => p.key === '11DE999999998|411');
    if (!party) throw new Error('no DE customer in the analytic report');
    party.closing = new Decimal(party.closing).plus(1).toFixed(2);
    expect(saftReconcileMonthly(files[12]!.figures, books)).toEqual([
      { what: 'Контрагент 11DE999999998|411: крайно салдо', file: '0.00', books: '1.00' },
    ]);
  });

  it('the files pass the check in the program (XSD and rules)', async () => {
    for (const m of MONTHS) {
      const r = await withTenant(app, owner, (c) =>
        checkSaftXml(c, { xml: files[m]!.xml, version: files[m]!.version, kind: 'M' }),
      );
      expect(r.issues, `месец ${m}`).toEqual([]);
    }
  });
});
