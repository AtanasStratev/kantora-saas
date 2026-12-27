/**
 * Protocols by чл. 117 ЗДДС in the DATABASE (migration 20261227100000, ADR-0064): numbers
 * without gaps, the chargeable date and the month, both ledgers, two entries, the change by
 * ал. 4, annulment in the same and in a later month, and the reconciliations: the VAT ledgers
 * with 4531/4532, the return with the ledgers, and the SAF-T files with the books.
 * All identifiers are fictitious ('9999…', the DE number has no meaning).
 */
import { randomBytes, randomUUID } from 'node:crypto';
import pg from 'pg';
import {
  NO_CHOICES,
  parseXml,
  saftFigures,
  saftReconcileMonthly,
  type VatTreatment,
} from '@kantora/domain';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createBankAccount } from './bank-accounts';
import { parseFieldKeys } from './field-crypto';
import { saftMonthlyBooks } from './saft-books';
import { checkSaftXml } from './saft-check';
import { setAccountSaft } from './saft-mapping';
import {
  saveSaftCompanyProfile,
  setCounterpartySaft,
  writeSaftMonthly,
  type SaftCompanyProfile,
} from './saft-monthly';
import { withTenant, withUser, type TenantContext } from './tenant';
import {
  postVatDocument,
  saveCompanyVatNumber,
  saveVatSettings,
  vatDocuments,
  vatLedger,
} from './vat';
import {
  annulVatProtocol,
  postVatProtocol,
  protocolNumbering,
  saveProtocolNumber,
  vatProtocolDocument,
  type VatProtocolInput,
} from './vat-protocol';
import { vatReconciliation } from './vat-reconciliation';
import { vatReturnPackage } from './vat-return';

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
const cp: Record<'bg' | 'de' | 'us', string> = { bg: '', de: '', us: '' };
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

const ln = (
  code: string,
  net: string,
  vat: string,
  treatment: VatTreatment = 'full_credit',
  over: Partial<VatProtocolInput['lines'][number]> = {},
): VatProtocolInput['lines'][number] => ({
  accountId: acc[code]!,
  description: 'Стока за продажба',
  quantity: '10',
  unit: 'бр.',
  net,
  treatment,
  rateKey: 'vat_rate_standard',
  vat,
  ...over,
});
const input = (over: Partial<VatProtocolInput> = {}): VatProtocolInput => ({
  basis: 'acquisition',
  change: null,
  issueDate: day(11, 20),
  taxEventDate: day(11, 5),
  counterpartyId: cp.de,
  supplierDocNumber: `RE-${randomBytes(3).toString('hex')}`,
  supplierDocDate: day(11, 7),
  supplierDocAdvance: false,
  ground: '',
  lines: [ln('304', '1000.00', '200.00')],
  ...over,
});
async function post(over: Partial<VatProtocolInput> = {}) {
  const r = await postVatProtocol(app, owner, input(over));
  if (!r.ok) throw new Error(r.problems.join(' '));
  return r;
}
const refused = async (over: Partial<VatProtocolInput> = {}) => {
  const r = await postVatProtocol(app, owner, input(over));
  return r.ok ? [] : r.problems;
};
const annul = (documentId: string, annulledOn: string, reason = 'Грешен доставчик') =>
  annulVatProtocol(app, owner, { documentId, annulledOn, reason });
const ledger = (m: number, book: 'sales' | 'purchases') => vatLedger(app, owner, periods[m]!, book);
/** The non-zero fields of a protocol in a ledger. */
const row = async (m: number, book: 'sales' | 'purchases', id: string) =>
  (await ledger(m, book)).records
    .filter((r) => r.documentId === id)
    .map((r) => Object.fromEntries(Object.entries(r.fields).filter(([, v]) => v !== '0.00')));
const entryLines = (documentId: string) =>
  withTenant(app, owner, async (c) =>
    (
      await c.query<{ l: string }>(
        `SELECT concat_ws(' ', to_char(e.entry_date, 'MM-DD'), a.code, l.side, l.amount, l.document_number) AS l
         FROM app.vat_document d
         JOIN app.journal_entry e ON e.id IN (d.entry_id, d.charge_entry_id)
         JOIN app.journal_line l ON l.entry_id = e.id JOIN app.account a ON a.id = l.account_id
         WHERE d.id = $1 ORDER BY e.number, l.line_no`,
        [documentId],
      )
    ).rows.map((r) => r.l),
  );

beforeAll(async () => {
  owner = await company('Протоколи');
  await withTenant(app, owner, async (c) => {
    await c.query(`UPDATE app.company SET eik = $2 WHERE id = $1`, [owner.companyId, EIK]);
    for (const [code, saft, type, needs] of [
      ['304', '304', 'Active', false],
      ['401', '401', 'Bifunctional', true],
      ['411', '411', 'Bifunctional', true],
      ['4531', '4531', 'Bifunctional', false],
      ['4532', '4532', 'Bifunctional', false],
      ['503', '503', 'Active', false],
      ['602', '60201', 'Active', false],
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
      ['bg', 'Доставчик Едно ООД', '999900031', 'BG999900031', 'BG', 'Пловдив'],
      ['de', 'Lieferant GmbH', null, 'DE999999999', 'DE', 'Berlin'],
      ['us', 'Cloud Inc', null, null, 'US', 'Dover'],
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
});
afterAll(() => Promise.all([admin.end(), app.end()]));

/** The protocols of the tests below, by name. */
const id: Record<string, string> = {};

describe('numbers (ППЗДДС чл. 80, ал. 2)', () => {
  it('start from the number the company sets, only before its first protocol', async () => {
    expect(await saveProtocolNumber(app, owner, '41')).toEqual({ ok: true });
    const first = await post();
    id.icd = first.documentId;
    expect(first.number).toBe('0000000041');
    expect(await withTenant(app, owner, protocolNumbering)).toEqual({ next: '42', started: true });
    expect(await saveProtocolNumber(app, owner, '90')).toMatchObject({ ok: false });
  });

  it('a refused protocol leaves no gap; two at the same time get different numbers', async () => {
    expect(await refused({ lines: [ln('304', '1000.00', '200.01')] })).toHaveLength(1);
    // Refused by the database, after the number was taken: a credit month before the charge.
    expect(await refused({ creditMonth: day(9, 1) })).toHaveLength(1);
    const two = await Promise.all([
      post({
        basis: 'foreign_supplier',
        counterpartyId: cp.us,
        issueDate: day(11, 12),
        taxEventDate: day(11, 10),
        supplierDocDate: day(11, 10),
        lines: [
          ln('602', '100.00', '20.00', 'partial_credit', { quantity: null, unit: null }),
          ln('602', '50.00', '10.00', 'no_credit', { quantity: null, unit: null }),
        ],
      }),
      post({ creditMonth: day(12, 1), issueDate: day(11, 21) }),
    ]);
    [id.service, id.laterCredit] = two.map((r) => r.documentId) as [string, string];
    expect(two.map((r) => r.number).sort()).toEqual(['0000000042', '0000000043']);
  });

  it('refuses a second protocol for the same invoice, and one without an EU supplier', async () => {
    const same = { supplierDocNumber: 'RE-1', supplierDocDate: day(11, 9) };
    id.annulledNow = (await post({ ...same, issueDate: day(11, 22) })).documentId;
    expect(await refused(same)).toEqual([expect.stringMatching(/вече има протокол/)]);
    expect(await refused({ counterpartyId: cp.bg })).toEqual([
      expect.stringMatching(/ДДС номер от друга държава/),
    ]);
    expect(await refused({ basis: 'foreign_supplier', counterpartyId: cp.bg })).toHaveLength(1);
    expect(
      await refused({
        lines: [ln('304', '1000.00', '200.00', 'full_credit', { quantity: null, unit: null })],
      }),
    ).toEqual([expect.stringMatching(/количество/)]);
  });
});

describe('posting and the two ledgers', () => {
  it('the supplier is owed the net on the tax event date; the VAT is charged on the protocol date', async () => {
    const doc = (
      await withTenant(app, owner, (c) =>
        c.query<{ n: string }>(
          'SELECT supplier_doc_number AS n FROM app.vat_document WHERE id = $1',
          [id.icd],
        ),
      )
    ).rows[0]!.n;
    expect(await entryLines(id.icd!)).toEqual([
      '11-05 304 D 1000.00',
      `11-05 401 C 1000.00 ${doc}`,
      '11-20 4531 D 200.00 0000000041',
      '11-20 4532 C 200.00 0000000041',
    ]);
    expect(await row(11, 'sales', id.icd!)).toEqual([
      { '02-10': '1000.00', '02-12': '1000.00', '02-20': '200.00', '02-22': '200.00' },
    ]);
    expect(await row(11, 'purchases', id.icd!)).toEqual([
      { '03-31': '1000.00', '03-41': '200.00' },
    ]);
  });

  it('services: 02-26; no credit is a cost; a foreign supplier without a VAT number has the code', async () => {
    expect(await row(11, 'sales', id.service!)).toEqual([
      { '02-10': '150.00', '02-26': '150.00', '02-20': '30.00', '02-22': '30.00' },
    ]);
    expect(await row(11, 'purchases', id.service!)).toEqual([
      { '03-30': '60.00', '03-32': '100.00', '03-42': '20.00' },
    ]);
    expect((await entryLines(id.service!)).filter((l) => l.startsWith('11-12'))).toEqual([
      expect.stringMatching(/4531 D 20\.00/),
      expect.stringMatching(/602 D 10\.00/),
      expect.stringMatching(/4532 C 30\.00/),
    ]);
    const rec = (await ledger(11, 'sales')).records.find((r) => r.documentId === id.service);
    expect([rec?.kindCode, rec?.counterpartyId]).toEqual(['09', '999999999999999']);
  });

  it('the credit may be used in a later month (чл. 72); the tax is due in the month of issue', async () => {
    expect(await row(11, 'sales', id.laterCredit!)).toHaveLength(1);
    expect(await row(11, 'purchases', id.laterCredit!)).toEqual([]);
    expect(await row(12, 'purchases', id.laterCredit!)).toHaveLength(1);
  });

  it('issued late: both ledgers of the month the tax became chargeable (чл. 81, ал. 5 ППЗДДС)', async () => {
    const r = await post({
      taxEventDate: day(10, 3),
      supplierDocDate: day(10, 5),
      issueDate: day(11, 25),
    });
    id.late = r.documentId;
    expect(r.chargeMonth).toBe(day(10, 1));
    expect((await entryLines(r.documentId)).at(-1)).toMatch(/^10-05 4532 C/);
    expect(await row(10, 'sales', r.documentId)).toHaveLength(1);
    expect(await row(10, 'purchases', r.documentId)).toHaveLength(1);
    // The credit of a late protocol cannot move (чл. 73а, ал. 2).
    expect(
      await refused({
        taxEventDate: day(10, 3),
        supplierDocDate: day(10, 5),
        issueDate: day(11, 25),
        creditMonth: day(11, 1),
      }),
    ).toEqual([expect.stringMatching(/след срока/)]);
    const pkg = await vatReturnPackage(app, owner, periods[10]!, NO_CHOICES, 'Иван Иванов');
    expect(pkg.notices).toContainEqual(expect.stringMatching(/издаден след срока/));
  });

  it('without an invoice the tax is chargeable on the 15th of the next month', async () => {
    expect(
      await refused({
        taxEventDate: day(11, 5),
        issueDate: day(12, 14),
        supplierDocNumber: null,
        supplierDocDate: null,
      }),
    ).toEqual([expect.stringMatching(/става изискуем на 15\.12/)]);
    const r = await post({
      taxEventDate: day(11, 28),
      issueDate: day(12, 16),
      supplierDocNumber: null,
      supplierDocDate: null,
    });
    id.noInvoice = r.documentId;
    expect(r.chargeMonth).toBe(day(12, 1));
    expect((await vatProtocolDocument(app, owner, r.documentId))?.chargeableDate).toBe(day(12, 15));
    // Listed also in the month of its tax event, for the user to find it.
    expect((await vatDocuments(app, owner, periods[11]!)).some((d) => d.id === r.documentId)).toBe(
      true,
    );
    expect((await vatDocuments(app, owner, periods[12]!)).some((d) => d.id === r.documentId)).toBe(
      true,
    );
  });

  it('exempt acquisition: 02-19 without tax or a second entry; чл. 163а: code 01 in column 8а', async () => {
    const e = await post({
      basis: 'acquisition_exempt',
      lines: [ln('304', '70.00', '0', 'no_credit', { rateKey: 'vat_rate_zero' })],
    });
    expect(e.chargeEntryNumber).toBeNull();
    expect(await row(11, 'sales', e.documentId)).toEqual([{ '02-19': '70.00' }]);
    const w = await post({
      basis: 'annex2_part1',
      counterpartyId: cp.bg,
      lines: [ln('304', '80.00', '16.00')],
    });
    const rec = (await ledger(11, 'sales')).records.find((r) => r.documentId === w.documentId);
    expect([rec?.supplyCode, rec?.fields['02-26'], rec?.fields['02-22']]).toEqual([
      '01',
      '80.00',
      '16.00',
    ]);
  });
});

describe('change and annulment', () => {
  it('a decrease by чл. 117, ал. 4 names the first protocol and is negative in both ledgers', async () => {
    const change = { originalId: id.icd!, decrease: true };
    expect(await refused({ change, taxEventDate: day(12, 10), issueDate: day(12, 10) })).toEqual([
      expect.stringMatching(/основанието за новия протокол/),
    ]);
    const r = await post({
      change,
      ground: 'Търговска отстъпка',
      taxEventDate: day(12, 10),
      issueDate: day(12, 10),
      supplierDocDate: day(12, 9),
      lines: [ln('304', '200.00', '40.00')],
    });
    id.decrease = r.documentId;
    expect(await row(12, 'sales', r.documentId)).toEqual([
      { '02-10': '-200.00', '02-12': '-200.00', '02-20': '-40.00', '02-22': '-40.00' },
    ]);
    expect(await row(12, 'purchases', r.documentId)).toEqual([
      { '03-31': '-200.00', '03-41': '-40.00' },
    ]);
    expect((await vatProtocolDocument(app, owner, r.documentId))?.original?.number).toBe(
      '0000000041',
    );
    expect(await annul(id.icd!, day(12, 20))).toEqual({
      ok: false,
      problems: [expect.stringMatching(/Първо анулирайте него/)],
    });
  });

  it('annulled in the month of issue: zeros in the sales, nothing in the purchases', async () => {
    expect(await annul(id.annulledNow!, day(11, 23))).toEqual({ ok: true });
    expect(await row(11, 'sales', id.annulledNow!)).toEqual([{}]);
    expect(await row(11, 'purchases', id.annulledNow!)).toEqual([]);
    expect(await annul(id.annulledNow!, day(11, 24))).toMatchObject({ ok: false });
    // The invoice can now have a new protocol.
    expect(
      (
        await post({
          supplierDocNumber: 'RE-1',
          supplierDocDate: day(11, 9),
          issueDate: day(11, 23),
        })
      ).ok,
    ).toBe(true);
  });

  it('annulled later: the opposite sign in both ledgers of the month of annulment', async () => {
    const r = await post({ issueDate: day(11, 24), lines: [ln('304', '300.00', '60.00')] });
    expect(await annul(r.documentId, day(12, 3))).toEqual({ ok: true });
    expect(await row(11, 'sales', r.documentId)).toEqual([
      { '02-10': '300.00', '02-12': '300.00', '02-20': '60.00', '02-22': '60.00' },
    ]);
    expect(await row(12, 'sales', r.documentId)).toEqual([
      { '02-10': '-300.00', '02-12': '-300.00', '02-20': '-60.00', '02-22': '-60.00' },
    ]);
    expect(await row(12, 'purchases', r.documentId)).toEqual([
      { '03-31': '-300.00', '03-41': '-60.00' },
    ]);
    // Annulled before the month of the credit: that month shows both records.
    const l = await post({
      issueDate: day(10, 20),
      taxEventDate: day(10, 10),
      supplierDocDate: day(10, 12),
      creditMonth: day(12, 1),
    });
    expect(await annul(l.documentId, day(11, 2))).toEqual({ ok: true });
    expect(await row(11, 'sales', l.documentId)).toHaveLength(1);
    expect(await row(12, 'purchases', l.documentId)).toHaveLength(2);
  });

  it('nothing in a posted protocol or an annulment can be changed or deleted', async () => {
    const run = (sql: string) => withTenant(app, owner, (c) => c.query(sql, [id.icd]));
    await expect(
      run(`UPDATE app.vat_document SET charge_ground = 'x' WHERE id = $1`),
    ).rejects.toThrow();
    await expect(run('DELETE FROM app.vat_document WHERE id = $1')).rejects.toThrow();
    await expect(
      run(`UPDATE app.vat_protocol_annulment SET reason = 'друго' WHERE document_id <> $1`),
    ).rejects.toThrow(/permission denied/);
    await expect(
      run('DELETE FROM app.vat_protocol_annulment WHERE document_id <> $1'),
    ).rejects.toThrow(/permission denied/);
  });
});

describe('reconciliation (CLAUDE.md, rule 5)', () => {
  it('both ledgers agree with 4531 and 4532 in every month: every difference is explained', async () => {
    for (const m of [10, 11, 12]) {
      const r = await vatReconciliation(app, owner, periods[m]!);
      expect(r.problems).toEqual([]);
      for (const s of r.sides) {
        expect([m, s.book, s.unexplained]).toEqual([m, s.book, '0.00']);
        // The sales always agree: the charge is posted in the month it is due for.
        if (s.book === 'sales') expect([m, s.difference, s.items]).toEqual([m, '0.00', []]);
      }
    }
  });

  it('the return: 01-12 and 01-22 are the protocols, and the files carry them', async () => {
    const sales = await ledger(11, 'sales');
    const pkg = await vatReturnPackage(app, owner, periods[11]!, { ...NO_CHOICES }, 'Иван Иванов');
    expect(pkg.cells['01-22']).toBe(sales.totals['02-22']);
    expect(Number(pkg.cells['01-12'])).toBe(
      Number(sales.totals['02-12']) + Number(sales.totals['02-26']),
    );
    const dec = await vatReturnPackage(app, owner, periods[12]!, NO_CHOICES, 'Иван Иванов');
    expect(dec.problems).toEqual([]);
    expect(
      dec
        .files!['PRODAGBI.TXT'].split('\r\n')
        .every((r) => r.slice(23, 25) === '09' || r.includes('09')),
    ).toBe(true);
  });

  it('SAF-T: in both sections with the supplier, type 09; valid and equal to the books', async () => {
    for (const m of [11, 12]) {
      const f = await monthFile(m);
      const check = await withTenant(app, owner, (c) =>
        checkSaftXml(c, { xml: f.xml, version: f.version, kind: 'M' }),
      );
      expect(check.issues, `месец ${m}`).toEqual([]);
      const books = await saftMonthlyBooks(app, owner, periods[m]!, m);
      expect(saftReconcileMonthly(f.figures, books), `месец ${m}`).toEqual([]);
      const sales = f.xml.slice(f.xml.indexOf('SalesInvoices>'), f.xml.indexOf('Payments>'));
      expect(sales).toContain('InvoiceType>09<');
      expect(sales).toContain('SupplierInfo>');
      expect(sales).not.toContain('CustomerInfo>');
    }
  });
});

describe('locks, roles and isolation', () => {
  it('a locked period takes neither a protocol nor an annulment, and no number is lost', async () => {
    const before = await withTenant(app, owner, protocolNumbering);
    const lock = (on: boolean) =>
      withTenant(app, owner, (c) =>
        c.query(
          `UPDATE app.period SET locked_at = CASE WHEN $2 THEN now() END,
                                 locked_by = CASE WHEN $2 THEN app.current_user_id() END WHERE id = $1`,
          [periods[10], on],
        ),
      );
    await lock(true);
    try {
      expect(
        (
          await refused({
            taxEventDate: day(10, 3),
            supplierDocDate: day(10, 5),
            issueDate: day(12, 5),
          })
        ).length,
      ).toBeGreaterThan(0);
      expect((await annul(id.late!, day(10, 30))).ok).toBe(false);
      // Late and exempt: no entry falls in October, only the ledgers.
      expect(
        await refused({
          basis: 'acquisition_exempt',
          taxEventDate: day(9, 30),
          supplierDocDate: day(10, 5),
          issueDate: day(12, 5),
          lines: [ln('304', '70.00', '0', 'no_credit', { rateKey: 'vat_rate_zero' })],
        }),
      ).toEqual(['Месецът на дневника е заключен.']);
      const late = await postVatDocument(app, owner, {
        direction: 'purchase',
        kind: 'invoice',
        number: 'L-1',
        issueDate: day(9, 5),
        taxEventDate: day(9, 5),
        counterpartyId: cp.bg,
        relatedId: null,
        ledgerMonth: day(10, 1),
        lines: [
          {
            accountId: acc['602']!,
            description: 'Услуга',
            net: '10.00',
            treatment: 'full_credit',
            rateKey: 'vat_rate_standard',
            vat: '2.00',
          },
        ],
      });
      expect(late).toEqual({ ok: false, problems: ['Месецът на дневника е заключен.'] });
    } finally {
      await lock(false);
    }
    expect(await withTenant(app, owner, protocolNumbering)).toEqual(before);
  });

  it('another office sees and annuls nothing', async () => {
    const other = await company('Друга');
    const foreign = { ...other, companyId: owner.companyId };
    expect(await vatProtocolDocument(app, foreign, id.icd!)).toBeNull();
    expect(
      await annulVatProtocol(app, foreign, {
        documentId: id.icd!,
        annulledOn: day(12, 1),
        reason: 'чужд',
      }),
    ).toMatchObject({ ok: false });
    for (const t of ['vat_protocol_annulment', 'vat_ledger_record']) {
      const count = (ctx: Ctx) =>
        withTenant(app, ctx, async (c) => (await c.query(`SELECT 1 FROM app.${t}`)).rowCount);
      expect(await count(owner)).toBeGreaterThan(0);
      expect(await count(foreign)).toBe(0);
      expect(await count(other)).toBe(0);
    }
  });

  it('an annulment is in the audit log', async () => {
    const r = await admin.query(
      `SELECT 1 FROM app.audit_log WHERE table_name = 'vat_protocol_annulment' AND company_id = $1`,
      [owner.companyId],
    );
    expect(r.rowCount).toBeGreaterThan(0);
  });
});

describe('quantities by account (ADR-0066)', () => {
  it('go to the account with a unit, only in that unit; other accounts take none', async () => {
    acc['305'] = await withTenant(
      app,
      owner,
      async (c) =>
        (
          await c.query<{ id: string }>(
            `INSERT INTO app.account (office_id, company_id, code, name, quantity_unit)
             VALUES ($1, $2, '305', 'Сметка 305', 'кг') RETURNING id`,
            [owner.officeId, owner.companyId],
          )
        ).rows[0]!.id,
    );
    expect(await refused({ lines: [ln('305', '1000.00', '200.00')] })).toEqual([
      'Ред 1: сметка 305 води количества в „кг“, а мярката е „бр.“.',
    ]);
    const r = await post({
      lines: [
        ln('305', '1000.00', '200.00', 'full_credit', { quantity: '12.5', unit: 'кг' }),
        ln('304', '100.00', '20.00'),
      ],
    });
    const lines = await withTenant(app, owner, (c) =>
      c.query<{ code: string; quantity: string }>(
        `SELECT a.code, l.quantity::text FROM app.vat_document d
         JOIN app.journal_line l ON l.entry_id IN (d.entry_id, d.charge_entry_id)
         JOIN app.account a ON a.id = l.account_id
         WHERE d.id = $1 AND l.quantity IS NOT NULL`,
        [r.documentId],
      ),
    );
    expect(lines.rows).toEqual([{ code: '305', quantity: '12.5000' }]);
  });
});
