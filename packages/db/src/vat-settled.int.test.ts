/**
 * Customs documents (07) and reports of the sales without an invoice (81) in the DATABASE
 * (migration 20270101100000, ADR-0079): their entry, the two ledgers, the return and its
 * files, the reconciliation with the VAT accounts, taking one out by mistake, the rules of the
 * database itself, roles and isolation. The rates are the real ones from legal_parameter.
 */
import { NO_CHOICES } from '@kantora/domain';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withTenant, withUser, type TenantContext } from './tenant';
import {
  postVatDocument,
  saveCompanyVatNumber,
  saveVatSettings,
  settledDefaults,
  settledDocument,
  vatDocuments,
  vatLedger,
  withdrawVatDocument,
} from './vat';
import { vatReconciliation } from './vat-reconciliation';
import { vatReturnPackage } from './vat-return';

const admin = new pg.Pool({ connectionString: process.env.DATABASE_URL });
const app = new pg.Pool({ connectionString: process.env.APP_DATABASE_URL });
const YEAR = new Date().getFullYear();
const day = (m: number, d: number) =>
  `${YEAR}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;

type Ctx = TenantContext & { companyId: string };
type Input = Parameters<typeof postVatDocument>[2];
let owner: Ctx;
const acc: Record<string, string> = {};
let supplier: string;
let periods: Record<number, string> = {};

async function user(): Promise<string> {
  const id = randomUUID();
  await admin.query(
    'INSERT INTO auth."user" (id, name, email, "emailVerified") VALUES ($1, $2, $3, true)',
    [id, 'Т', `${id}@test.local`],
  );
  return id;
}
async function company(): Promise<Ctx> {
  const userId = await user();
  const officeId = await withUser(
    app,
    userId,
    async (c) =>
      (await c.query<{ id: string }>(`SELECT app.register_office('Внос') AS id`)).rows[0]!.id,
  );
  const companyId = await withTenant(
    app,
    { userId, officeId },
    async (c) =>
      (await c.query<{ id: string }>(`SELECT app.create_company('Внос ООД') AS id`)).rows[0]!.id,
  );
  return { userId, officeId, companyId };
}

beforeAll(async () => {
  owner = await company();
  await withTenant(app, owner, async (c) => {
    for (const [code, needs] of [
      ['304', false],
      ['401', true],
      ['411', true],
      ['4531', false],
      ['4532', false],
      ['458', false],
      ['501', false],
      ['702', false],
    ] as const) {
      acc[code] = (
        await c.query<{ id: string }>(
          `INSERT INTO app.account (office_id, company_id, code, name, needs_counterparty, needs_document)
           VALUES ($1, $2, $3, $4, $5, $5) RETURNING id`,
          [owner.officeId, owner.companyId, code, `Сметка ${code}`, needs],
        )
      ).rows[0]!.id;
    }
    supplier = (
      await c.query<{ id: string }>(
        `INSERT INTO app.counterparty (office_id, company_id, name, country) VALUES ($1, $2, 'Supplier Inc', 'US')
         RETURNING id`,
        [owner.officeId, owner.companyId],
      )
    ).rows[0]!.id;
    periods = Object.fromEntries(
      (await c.query<{ id: string; month: number }>('SELECT id, month FROM app.period')).rows.map(
        (p) => [p.month, p.id],
      ),
    );
  });
  await saveCompanyVatNumber(app, owner, 'BG999900077');
  await saveVatSettings(app, owner, {
    inputVatAccountId: acc['4531']!,
    outputVatAccountId: acc['4532']!,
    supplierAccountId: acc['401']!,
    customerAccountId: acc['411']!,
  });
});

afterAll(async () => {
  await Promise.all([admin.end(), app.end()]);
});

const customs = (over: Partial<Input> = {}): Input => ({
  direction: 'purchase',
  kind: 'customs',
  number: '26BG001000123456R7',
  issueDate: day(3, 5),
  taxEventDate: day(3, 5),
  counterpartyId: supplier,
  relatedId: null,
  settlementAccountId: acc['458']!,
  goodsDescription: 'Внос на стоки',
  lines: [
    {
      accountId: '',
      description: 'Стоки',
      net: '1000.00',
      treatment: 'full_credit',
      rateKey: 'vat_rate_standard',
      vat: '200.03',
    },
    {
      accountId: acc['304']!,
      description: 'Стоки за освободени доставки',
      net: '100.00',
      treatment: 'no_credit',
      rateKey: 'vat_rate_standard',
      vat: '20.00',
    },
  ],
  ...over,
});
const report = (over: Partial<Input> = {}): Input => ({
  direction: 'sale',
  kind: 'sales_report',
  number: '1',
  issueDate: day(3, 31),
  taxEventDate: day(3, 31),
  counterpartyId: null,
  relatedId: null,
  settlementAccountId: acc['501']!,
  goodsDescription: 'Продажби на дребно',
  lines: [
    {
      accountId: acc['702']!,
      description: 'Оборот 20 %',
      net: '500.00',
      treatment: 'domestic_20',
      rateKey: 'vat_rate_standard',
      vat: '99.97',
    },
    {
      accountId: acc['702']!,
      description: 'Оборот 9 %',
      net: '100.00',
      treatment: 'domestic_9',
      rateKey: 'vat_rate_reduced_9',
      vat: '9.00',
    },
    {
      accountId: acc['702']!,
      description: 'Освободени',
      net: '50.00',
      treatment: 'exempt',
      rateKey: null,
      vat: '0',
    },
  ],
  ...over,
});
const entryLines = (entryId: string) =>
  withTenant(app, owner, async (c) =>
    (
      await c.query<{
        code: string;
        side: string;
        amount: string;
        cp: boolean;
        doc: string | null;
      }>(
        `SELECT a.code, l.side, l.amount::text, l.counterparty_id IS NOT NULL AS cp, l.document_number AS doc
         FROM app.journal_line l JOIN app.account a ON a.id = l.account_id
         WHERE l.entry_id = $1 ORDER BY l.line_no`,
        [entryId],
      )
    ).rows.map((l) => [l.code, l.side, l.amount, l.cp, l.doc]),
  );
const post = async (d: Input) => {
  const r = await postVatDocument(app, owner, d);
  if (!r.ok) throw new Error(r.problems.join(' '));
  return r;
};
const problemsOf = async (d: Input) => {
  const r = await postVatDocument(app, owner, d);
  return r.ok ? [] : r.problems;
};

describe('a customs document and a report of sales', () => {
  let customsId: string;
  let reportId: string;

  it('the customs document posts only the VAT, owed to the customs and not to the supplier', async () => {
    const r = await post(customs());
    customsId = r.documentId;
    expect(await entryLines(r.entryId)).toEqual([
      ['4531', 'D', '200.03', true, '26BG001000123456R7'],
      ['304', 'D', '20.00', false, null],
      ['458', 'C', '220.03', false, '26BG001000123456R7'],
    ]);
  });

  it('the report posts the turnover to cash, without a customer', async () => {
    const r = await post(report());
    reportId = r.documentId;
    expect(await entryLines(r.entryId)).toEqual([
      ['501', 'D', '758.97', false, '1'],
      ['702', 'C', '500.00', false, null],
      ['702', 'C', '100.00', false, null],
      ['702', 'C', '50.00', false, null],
      ['4532', 'C', '108.97', false, '1'],
    ]);
    const listed = await vatDocuments(app, owner, periods[3]!);
    expect(listed.map((d) => [d.kind, d.counterparty, d.net, d.vat])).toEqual([
      ['customs', 'Supplier Inc', '1100.00', '220.03'],
      ['sales_report', null, '650.00', '108.97'],
    ]);
    // The same documents, looked for in the whole year from another month.
    expect(await vatDocuments(app, owner, periods[9]!)).toEqual([]);
    expect(await vatDocuments(app, owner, periods[9]!, true)).toEqual(listed);
  });

  it('both are in their ledger with codes 07 and 81', async () => {
    const buy = await vatLedger(app, owner, periods[3]!, 'purchases');
    expect(buy.records.map((r) => [r.kindCode, r.counterpartyId, r.counterpartyName])).toEqual([
      ['07', '999999999999999', 'Supplier Inc'],
    ]);
    expect(buy.totals).toMatchObject({ '03-30': '120.00', '03-31': '1000.00', '03-41': '200.03' });
    const sell = await vatLedger(app, owner, periods[3]!, 'sales');
    expect(sell.records.map((r) => [r.kindCode, r.number, r.counterpartyId])).toEqual([
      ['81', '1', ''],
    ]);
    expect(sell.totals).toMatchObject({
      '02-10': '600.00',
      '02-11': '500.00',
      '02-21': '99.97',
      '02-13': '100.00',
      '02-24': '9.00',
      '02-19': '50.00',
      '02-20': '108.97',
    });
  });

  it('the return and its files are ready, with an empty customer for 81', async () => {
    const pack = await vatReturnPackage(app, owner, periods[3]!, NO_CHOICES, 'Иван Тестов');
    expect(pack.problems).toEqual([]);
    const sales = pack.files!['PRODAGBI.TXT'];
    // 02-00 (15), 02-01 (6), 02-02 (4), 02-03 (15), 02-04 (2), 02-05 (20), 02-06 (10), 02-07 (15)
    expect(sales.slice(40, 42)).toBe('81');
    expect(sales.slice(42, 62)).toBe('1'.padEnd(20));
    expect(sales.slice(72, 87)).toBe(' '.repeat(15));
    const buys = pack.files!['POKUPKI.TXT'];
    expect(buys.slice(40, 42)).toBe('07');
    expect(buys.slice(42, 62)).toBe('26BG001000123456R7  ');
    expect(buys.slice(72, 87)).toBe('999999999999999');
  });

  it('the ledgers reconcile with the VAT accounts, without any difference to explain', async () => {
    const r = await vatReconciliation(app, owner, periods[3]!);
    expect(r.sides.map((s) => [s.book, s.ledgerVat, s.accountTurnover, s.items])).toEqual([
      ['sales', '108.97', '108.97', []],
      ['purchases', '200.03', '200.03', []],
    ]);
  });

  it('the form starts with the accounts of last time and the next number', async () => {
    expect(await withTenant(app, owner, (c) => settledDefaults(c))).toEqual({
      accounts: { customs: acc['458'], sales_report: acc['501'] },
      reportNumber: '2',
    });
  });

  it('says what is wrong before posting', async () => {
    expect(await problemsOf(customs({ counterpartyId: null, settlementAccountId: null }))).toEqual([
      'Изберете доставчика на стоките.',
      'Изберете сметката, по която се дължи ДДС на митниците.',
    ]);
    expect(await problemsOf(customs({ settlementAccountId: acc['401']! }))).toEqual([
      'Сметка 401 се води по контрагенти. Изберете друга сметка за разплащане.',
    ]);
    expect(await problemsOf(customs())).toEqual(['Документ с този номер вече има.']);
    expect(await problemsOf(report())).toEqual(['Документ с този номер вече има.']);
    expect(
      await problemsOf(
        report({ number: '9', lines: [{ ...report().lines[2]!, treatment: 'services_21_2' }] }),
      ),
    ).toEqual(['Ред 1: този вид облагане не се използва в такъв документ.']);
    expect(await problemsOf(report({ number: '9', taxEventDate: day(2, 20) }))).toEqual([
      'Отчетът за продажбите се съставя най-късно на последния ден от месеца (ЗДДС, чл. 119).',
    ]);
  });

  it('the database itself refuses them without what the law and the files need', async () => {
    const insert = (fields: Record<string, unknown>) =>
      withTenant(app, owner, (c) => {
        const all: Record<string, unknown> = {
          office_id: owner.officeId,
          company_id: owner.companyId,
          issue_date: day(3, 5),
          tax_event_date: day(3, 5),
          ...fields,
        };
        const keys = Object.keys(all);
        return c.query(
          `INSERT INTO app.vat_document (${keys.join(', ')}) VALUES (${keys.map((_, i) => `$${i + 1}`).join(', ')})`,
          Object.values(all),
        );
      });
    const c = { direction: 'purchase', kind: 'customs', number: 'N1', counterparty_id: supplier };
    const s = { direction: 'sale', kind: 'sales_report', number: 'N1' };
    for (const bad of [
      c, // no settlement account
      { ...c, settlement_account_id: acc['458'], direction: 'sale' },
      { ...c, settlement_account_id: acc['458'], counterparty_id: null },
      { ...c, settlement_account_id: acc['458'], number: 'N 1' },
      { ...c, settlement_account_id: acc['458'], issue_date: day(4, 1) },
      s,
      { ...s, settlement_account_id: acc['501'], counterparty_id: supplier },
      { ...s, settlement_account_id: acc['501'], issue_date: day(4, 1) },
      { ...s, kind: 'invoice' }, // an invoice still needs its customer
      { ...s, kind: 'invoice', counterparty_id: supplier, settlement_account_id: acc['501'] },
    ]) {
      await expect(insert(bad), JSON.stringify(bad)).rejects.toThrow(/vat_document_settled_check/);
    }
  });

  it('one entered by mistake leaves its ledger with the reversal, and can be entered again', async () => {
    const change = (sql: string, args: unknown[]) =>
      withTenant(app, owner, (c) => c.query(sql, args));
    // Not by changing the document, and not without the reversal of its entry.
    await expect(
      change(`UPDATE app.vat_document SET number = 'X' WHERE id = $1`, [customsId]),
    ).rejects.toThrow('Осчетоводен документ не се променя.');
    await expect(
      change(
        `UPDATE app.vat_document SET reversal_id = entry_id, withdrawn_on = CURRENT_DATE,
                withdrawn_reason = 'грешка' WHERE id = $1`,
        [customsId],
      ),
    ).rejects.toThrow('Статията на документа не е сторнирана.');

    expect(
      await withdrawVatDocument(app, owner, { documentId: customsId, reason: 'Грешна основа' }),
    ).toEqual({ ok: true });
    expect(
      await withdrawVatDocument(app, owner, { documentId: customsId, reason: 'Още веднъж' }),
    ).toEqual({ ok: false, problems: ['Документът вече е премахнат от дневника.'] });
    const gone = await settledDocument(app, owner, customsId);
    expect(gone?.withdrawn?.reason).toBe('Грешна основа');
    expect(gone?.entries.map((e) => e.label)).toEqual(['осчетоводяване', 'сторно']);
    expect((await vatLedger(app, owner, periods[3]!, 'purchases')).records).toEqual([]);
    let rec = await vatReconciliation(app, owner, periods[3]!);
    expect(rec.sides.map((s) => [s.ledgerVat, s.accountTurnover, s.items])).toEqual([
      ['108.97', '108.97', []],
      ['0.00', '0.00', []],
    ]);

    // The right one, with the same number.
    const again = customs();
    await post({ ...again, lines: [{ ...again.lines[0]!, net: '900.00', vat: '180.00' }] });
    rec = await vatReconciliation(app, owner, periods[3]!);
    expect(rec.sides[1]).toMatchObject({ ledgerVat: '180.00', items: [], unexplained: '0.00' });
  });

  it('an entry reversed by hand keeps its reversal', async () => {
    const r = await post(report({ number: '2' }));
    const reversal = await withTenant(
      app,
      owner,
      async (c) =>
        (
          await c.query<{ id: string }>('SELECT app.reverse_entry($1, $2) AS id', [
            r.entryId,
            day(3, 31),
          ])
        ).rows[0]!.id,
    );
    expect(
      await withdrawVatDocument(app, owner, { documentId: r.documentId, reason: 'Двоен' }),
    ).toEqual({ ok: true });
    const d = await settledDocument(app, owner, r.documentId);
    expect(d?.entries[1]?.id).toBe(reversal);
  });

  it('a credit claimed in a later month', async () => {
    await post(
      customs({
        number: 'BG/5800-4/1',
        issueDate: day(5, 20),
        taxEventDate: day(5, 20),
        ledgerMonth: day(6, 1),
        lines: [customs().lines[0]!],
      }),
    );
    expect((await vatLedger(app, owner, periods[5]!, 'purchases')).records).toEqual([]);
    expect((await vatLedger(app, owner, periods[6]!, 'purchases')).records).toHaveLength(1);
    const rec = await vatReconciliation(app, owner, periods[6]!);
    expect(rec.sides[1]).toMatchObject({ ledgerVat: '200.03', unexplained: '0.00' });
  });

  it('a locked month takes neither a new document nor a withdrawal', async () => {
    await withTenant(app, owner, (c) =>
      c.query('UPDATE app.period SET locked_at = now(), locked_by = $2 WHERE id = $1', [
        periods[3],
        owner.userId,
      ]),
    );
    const late = await postVatDocument(app, owner, report({ number: '7' }));
    expect(late.ok).toBe(false);
    const w = await withdrawVatDocument(app, owner, { documentId: reportId, reason: 'Късно' });
    expect(w.ok).toBe(false);
    expect((await vatLedger(app, owner, periods[3]!, 'sales')).records).toHaveLength(1);
  });

  it('another office cannot see or touch them', async () => {
    const other = await company();
    expect(await settledDocument(app, other, reportId)).toBeNull();
    expect(await withdrawVatDocument(app, other, { documentId: reportId, reason: 'Чужд' })).toEqual(
      { ok: false, problems: ['Документът не е намерен.'] },
    );
    expect(
      await settledDocument(app, { ...other, companyId: owner.companyId }, reportId),
    ).toBeNull();
    // The account of another company is not accepted for the settlement.
    expect(await problemsOf(report({ number: '8', settlementAccountId: randomUUID() }))).toEqual([
      'Сметката за разплащане не е намерена.',
    ]);
  });
});
