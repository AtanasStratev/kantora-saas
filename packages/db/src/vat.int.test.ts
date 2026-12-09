/**
 * VAT documents in the DATABASE (migration 20261128100000, ADR-0018): posting with its
 * entry, the rate checked against legal_parameter on the tax event date, immutability,
 * roles and isolation. The rate used here is a FICTITIOUS test parameter (10 %), created
 * for the test and removed afterwards; real rates come only from an official source.
 */
import { encodeCp1251, lineVat, NO_CHOICES, recordLength, SALES_LAYOUT } from '@kantora/domain';
import Decimal from 'decimal.js';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { analyticReport } from './analytic-reports';
import { trialBalance } from './reports';
import {
  postVatDocument,
  saveCompanyVatNumber,
  saveVatSettings,
  vatDocuments,
  vatLedger,
  vatRates,
} from './vat';
import { vatReturnPackage } from './vat-return';
import { saveViesSettings, viesPackage } from './vies';
import { vatReconciliation } from './vat-reconciliation';
import { counterpartyVatNumber, recordVatNumberCheck, vatNumberChecks } from './vies-check';
import { withTenant, withUser, type TenantContext } from './tenant';

const admin = new pg.Pool({ connectionString: process.env.DATABASE_URL });
const app = new pg.Pool({ connectionString: process.env.APP_DATABASE_URL });
const RATE = `vat_rate_test_${randomBytes(4).toString('hex')}`;
const YEAR = new Date().getFullYear();
const day = (m: number, d: number) =>
  `${YEAR}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;

type Ctx = TenantContext & { companyId: string };
let owner: Ctx;
const acc: Record<string, string> = {};
let cp: string;
let periods: Record<number, string> = {};

async function company(): Promise<Ctx> {
  const userId = randomUUID();
  await admin.query(
    'INSERT INTO auth."user" (id, name, email, "emailVerified") VALUES ($1, $2, $3, true)',
    [userId, 'Т', `${userId}@test.local`],
  );
  const officeId = await withUser(
    app,
    userId,
    async (c) =>
      (await c.query<{ id: string }>(`SELECT app.register_office('ДДС') AS id`)).rows[0]!.id,
  );
  const companyId = await withTenant(
    app,
    { userId, officeId },
    async (c) =>
      (await c.query<{ id: string }>(`SELECT app.create_company('ДДС ООД') AS id`)).rows[0]!.id,
  );
  return { userId, officeId, companyId };
}

beforeAll(async () => {
  const c = await admin.connect();
  try {
    await c.query('BEGIN');
    await c.query(`SELECT set_config('app.system_actor', 'test-vat', true)`);
    await c.query(
      `INSERT INTO app.legal_parameter (key, value_numeric, valid_from, valid_to, source_url, source_ref, verified_at)
       VALUES ($1, 10, $2, $3, 'https://test.invalid', 'ТЕСТ: измислена ставка', CURRENT_DATE)`,
      [RATE, day(1, 1), day(6, 30)],
    );
    await c.query('COMMIT');
  } finally {
    c.release();
  }
  owner = await company();
  await withTenant(app, owner, async (c) => {
    for (const [code, needs] of [
      ['401', true],
      ['411', true],
      ['4531', false],
      ['4532', false],
      ['601', false],
      ['703', false],
    ] as const) {
      acc[code] = (
        await c.query<{ id: string }>(
          `INSERT INTO app.account (office_id, company_id, code, name, needs_counterparty, needs_document)
           VALUES ($1, $2, $3, $4, $5, $5) RETURNING id`,
          [owner.officeId, owner.companyId, code, `Сметка ${code}`, needs],
        )
      ).rows[0]!.id;
    }
    cp = (
      await c.query<{ id: string }>(
        `INSERT INTO app.counterparty (office_id, company_id, name) VALUES ($1, $2, 'Доставчик') RETURNING id`,
        [owner.officeId, owner.companyId],
      )
    ).rows[0]!.id;
    periods = Object.fromEntries(
      (await c.query<{ id: string; month: number }>('SELECT id, month FROM app.period')).rows.map(
        (p) => [p.month, p.id],
      ),
    );
  });
});

afterAll(async () => {
  const c = await admin.connect();
  try {
    await c.query('BEGIN');
    await c.query(`SELECT set_config('app.system_actor', 'test-vat', true)`);
    await c.query('DELETE FROM app.legal_parameter WHERE key = $1', [RATE]);
    await c.query('COMMIT');
  } finally {
    c.release();
  }
  await Promise.all([admin.end(), app.end()]);
});

const doc = (over: Partial<Parameters<typeof postVatDocument>[2]> = {}) => ({
  direction: 'purchase' as const,
  kind: 'invoice' as const,
  number: '0000000001',
  issueDate: day(3, 5),
  taxEventDate: day(3, 5),
  counterpartyId: cp,
  relatedId: null,
  lines: [
    {
      accountId: acc['601']!,
      description: 'Материали',
      net: '100.00',
      treatment: 'full_credit' as const,
      rateKey: RATE as string | null,
      vat: '10.00',
    },
  ],
  ...over,
});

describe('VAT documents', () => {
  it('lists only the rates valid on the date', async () => {
    const on = (d: string) => withTenant(app, owner, (c) => vatRates(c, d));
    expect((await on(day(3, 1))).find((r) => r.key === RATE)?.percent).toBe('10');
    expect((await on(day(7, 1))).find((r) => r.key === RATE)).toBeUndefined();
  });

  it('refuses to post without the VAT settings', async () => {
    const r = await postVatDocument(app, owner, doc());
    expect(r).toEqual({
      ok: false,
      problems: [
        'В настройките на ДДС липсва сметка за доставчиците.',
        'В настройките на ДДС липсва сметка за ДДС за покупките.',
      ],
    });
  });

  it('a purchase invoice posts its entry with the supplier analytics', async () => {
    await saveVatSettings(app, owner, {
      inputVatAccountId: acc['4531']!,
      outputVatAccountId: acc['4532']!,
      supplierAccountId: acc['401']!,
      customerAccountId: acc['411']!,
    });
    const r = await postVatDocument(app, owner, doc());
    if (!r.ok) throw new Error(r.problems.join(' '));
    const lines = await withTenant(
      app,
      owner,
      async (c) =>
        (
          await c.query<{
            code: string;
            side: string;
            amount: string;
            document_number: string | null;
          }>(
            `SELECT a.code, l.side, l.amount::text, l.document_number FROM app.journal_line l
           JOIN app.account a ON a.id = l.account_id WHERE l.entry_id = $1 ORDER BY l.line_no`,
            [r.entryId],
          )
        ).rows,
    );
    expect(lines.map((l) => [l.code, l.side, l.amount, l.document_number])).toEqual([
      ['601', 'D', '100.00', null],
      ['4531', 'D', '10.00', '0000000001'],
      ['401', 'C', '110.00', '0000000001'],
    ]);
    const rep = await analyticReport(app, owner, acc['401']!, 'document', periods[3]!, 3, 3);
    expect(rep.rows.map((x) => [x.document_number, x.closing])).toEqual([
      ['0000000001', '-110.00'],
    ]);
    expect((await trialBalance(app, owner, periods[3]!, 3, 3)).reconciled).toBe(true);
  });

  it('a credit note swaps the sides; a sale must carry the computed VAT', async () => {
    const [first] = await vatDocuments(app, owner, periods[3]!);
    const cn = await postVatDocument(
      app,
      owner,
      doc({
        kind: 'credit_note',
        number: '0000000002',
        relatedId: first!.id,
        lines: [{ ...doc().lines[0]!, net: '20.00', vat: '2.00' }],
      }),
    );
    expect(cn.ok).toBe(true);
    const sale = await postVatDocument(
      app,
      owner,
      doc({
        direction: 'sale',
        number: '0000000001',
        lines: [
          {
            accountId: acc['703']!,
            description: 'Услуга',
            net: '19.99',
            treatment: 'domestic_20' as const,
            rateKey: 'vat_rate_standard',
            vat: '3.99',
          },
        ],
      }),
    );
    expect(sale).toEqual({
      ok: false,
      problems: [
        `Ред 1: ДДС на продажба е ${lineVat('19.99', '20').replace('.', ',')} (по ставката).`,
      ],
    });
    const docs = await vatDocuments(app, owner, periods[3]!);
    expect(docs.map((d) => [d.direction, d.kind, d.net, d.vat])).toEqual([
      ['purchase', 'invoice', '100.00', '10.00'],
      ['purchase', 'credit_note', '20.00', '2.00'],
    ]);
  });

  it('the database refuses a rate without a verified parameter on the tax date', async () => {
    const r = await postVatDocument(
      app,
      owner,
      doc({ number: '0000000003', issueDate: day(7, 1), taxEventDate: day(7, 1) }),
    );
    expect(r).toEqual({
      ok: false,
      problems: [`Ред 1: няма проверена ставка „${RATE}“ към 01.07.${YEAR}.`],
    });
    // Directly in the database, bypassing the application: refused as well.
    await expect(
      withTenant(app, owner, async (c) => {
        const d = await c.query<{ id: string }>(
          `INSERT INTO app.vat_document (office_id, company_id, direction, kind, number, issue_date, tax_event_date, counterparty_id)
           VALUES ($1, $2, 'purchase', 'invoice', 'X-1', $3, $3, $4) RETURNING id`,
          [owner.officeId, owner.companyId, day(7, 1), cp],
        );
        await c.query(
          `INSERT INTO app.vat_document_line (office_id, company_id, document_id, line_no, account_id, net_amount, treatment, rate_key, rate_percent, vat_amount)
           VALUES ($1, $2, $3, 1, $4, 10, 'full_credit', 'vat_rate_made_up', 20, 2)`,
          [owner.officeId, owner.companyId, d.rows[0]!.id, acc['601']],
        );
        const e = await c.query<{ id: string }>(
          `INSERT INTO app.journal_entry (office_id, company_id, period_id, entry_date, created_by)
           VALUES ($1, $2, $3, $4, $5) RETURNING id`,
          [owner.officeId, owner.companyId, periods[7], day(7, 1), owner.userId],
        );
        await c.query(
          `UPDATE app.vat_document SET status = 'posted', entry_id = $2 WHERE id = $1`,
          [d.rows[0]!.id, e.rows[0]!.id],
        );
      }),
    ).rejects.toThrow('Ред 1: няма проверена ставка „vat_rate_made_up“');
  });

  it('a posted document never changes; the same supplier number is refused', async () => {
    const [first] = await vatDocuments(app, owner, periods[3]!);
    await expect(
      withTenant(app, owner, (c) =>
        c.query(`UPDATE app.vat_document SET number = 'Y' WHERE id = $1`, [first!.id]),
      ),
    ).rejects.toThrow('Осчетоводен документ не се променя.');
    await expect(
      withTenant(app, owner, (c) =>
        c.query(`DELETE FROM app.vat_document_line WHERE document_id = $1`, [first!.id]),
      ),
    ).rejects.toThrow('Осчетоводен документ не се променя.');
    expect(await postVatDocument(app, owner, doc())).toEqual({
      ok: false,
      problems: ['Документ с този номер вече има.'],
    });
  });
});

describe('VAT ledgers (ППЗДДС приложение № 12)', () => {
  it('the purchase ledger of March: the invoice and its credit note (negative), numbered 1, 2', async () => {
    const led = await vatLedger(app, owner, periods[3]!, 'purchases');
    expect(
      led.records.map((r) => [r.seq, r.kindCode, r.number, r.fields['03-31'], r.fields['03-41']]),
    ).toEqual([
      [1, '01', '0000000001', '100.00', '10.00'],
      [2, '03', '0000000002', '-20.00', '-2.00'],
    ]);
    expect([led.totals['03-31'], led.totals['03-41']]).toEqual(['80.00', '8.00']);
  });

  it('a sale at the standard rate and an exempt sale go to their columns; exempt has no rate', async () => {
    const sale = await postVatDocument(
      app,
      owner,
      doc({
        direction: 'sale',
        number: '0000000100',
        lines: [
          {
            accountId: acc['703']!,
            description: 'Услуга',
            net: '200.00',
            treatment: 'domestic_20',
            rateKey: 'vat_rate_standard',
            vat: '40.00',
          },
          {
            accountId: acc['703']!,
            description: 'Освободена',
            net: '50.00',
            treatment: 'exempt',
            rateKey: null,
            vat: '0.00',
          },
        ],
      }),
    );
    if (!sale.ok) throw new Error(sale.problems.join(' '));
    const led = await vatLedger(app, owner, periods[3]!, 'sales');
    const r = led.records.find((x) => x.number === '0000000100')!;
    expect([
      r.fields['02-10'],
      r.fields['02-11'],
      r.fields['02-21'],
      r.fields['02-19'],
      r.fields['02-20'],
    ]).toEqual(['200.00', '200.00', '40.00', '50.00', '40.00']);
    expect(
      await postVatDocument(
        app,
        owner,
        doc({
          direction: 'sale',
          number: '0000000101',
          lines: [
            {
              accountId: acc['703']!,
              description: 'x',
              net: '1.00',
              treatment: 'exempt',
              rateKey: 'vat_rate_standard',
              vat: '0.20',
            },
          ],
        }),
      ),
    ).toEqual({ ok: false, problems: ['Ред 1: при този вид облагане няма ДДС.'] });
  });

  it('a purchase may go to a later ledger month, at most 12 months after the tax event (чл. 72)', async () => {
    const later = await postVatDocument(
      app,
      owner,
      doc({ number: '0000000200', ledgerMonth: day(5, 1) }),
    );
    expect(later.ok).toBe(true);
    expect(
      (await vatLedger(app, owner, periods[5]!, 'purchases')).records.map((r) => r.number),
    ).toEqual(['0000000200']);
    expect(
      (await vatLedger(app, owner, periods[3]!, 'purchases')).records.map((r) => r.number),
    ).not.toContain('0000000200');
    const tooEarly = await postVatDocument(
      app,
      owner,
      doc({ number: '0000000201', ledgerMonth: day(2, 1) }),
    );
    expect(tooEarly).toMatchObject({
      ok: false,
      problems: [expect.stringContaining('vat_document_ledger_month_check')],
    });
  });

  it('the database refuses a treatment that does not fit the rate or the direction', async () => {
    const [first] = await vatDocuments(app, owner, periods[3]!);
    await expect(
      withTenant(app, owner, async (c) => {
        const d = await c.query<{ id: string }>(
          `INSERT INTO app.vat_document (office_id, company_id, direction, kind, number, issue_date, tax_event_date, counterparty_id, ledger_month)
           VALUES ($1, $2, 'sale', 'invoice', 'T-1', $3, $3, $4, date_trunc('month', $3::date)::date) RETURNING id`,
          [owner.officeId, owner.companyId, day(3, 9), cp],
        );
        await c.query(
          `INSERT INTO app.vat_document_line (office_id, company_id, document_id, line_no, account_id, net_amount, treatment, rate_key, rate_percent, vat_amount)
           VALUES ($1, $2, $3, 1, $4, 10, 'domestic_20', 'vat_rate_reduced_9', 9, 0.9)`,
          [owner.officeId, owner.companyId, d.rows[0]!.id, acc['703']],
        );
      }),
    ).rejects.toThrow(/vat_document_line_treatment_rate_check/);
    await expect(
      withTenant(app, owner, (c) =>
        c.query(
          `INSERT INTO app.vat_document_line (office_id, company_id, document_id, line_no, account_id, net_amount, treatment, rate_key, rate_percent, vat_amount)
           VALUES ($1, $2, $3, 9, $4, 10, 'domestic_20', 'vat_rate_standard', 20, 2)`,
          [owner.officeId, owner.companyId, first!.id, acc['601']],
        ),
      ),
    ).rejects.toThrow();
  });
});

describe('VAT return and the NAP files (ADR-0020)', () => {
  it('nothing is exported while the company VAT number or a counterparty ID is missing', async () => {
    const pkg = await vatReturnPackage(app, owner, periods[3]!, NO_CHOICES, 'Иван Иванов');
    expect(pkg.files).toBeNull();
    expect(pkg.problems).toContain('Фирмата няма ДДС номер (Настройки на ДДС).');
    expect(pkg.problems).toContainEqual(
      expect.stringMatching(/^Дневник за покупките, № 1 \(0000000001\): контрагентът няма/),
    );
    expect(
      (await vatReturnPackage(app, owner, periods[3]!, NO_CHOICES, ' ')).problems,
    ).toContainEqual(expect.stringMatching(/00-04/));
  });

  it('the cells equal the ledger totals; the files have one record per ledger row', async () => {
    // Fictitious identifiers: test values only.
    expect(await saveCompanyVatNumber(app, owner, 'BG000000000')).toBe(true);
    await withTenant(app, owner, (c) =>
      c.query(`UPDATE app.counterparty SET eik = '000000000' WHERE id = $1`, [cp]),
    );
    const pkg = await vatReturnPackage(app, owner, periods[3]!, NO_CHOICES, 'Иван Иванов');
    expect(pkg.problems).toEqual([]);
    const sales = await vatLedger(app, owner, periods[3]!, 'sales');
    const purchases = await vatLedger(app, owner, periods[3]!, 'purchases');
    // Reconciliation: the return is the ledgers' totals (ППЗДДС приложение № 12, DEKLAR).
    expect(pkg.cells['01-01']).toBe(sales.totals['02-10']);
    expect(pkg.cells['01-20']).toBe(sales.totals['02-20']);
    expect(pkg.cells['01-41']).toBe(purchases.totals['03-41']);
    const files = pkg.files!;
    const sRecs = files['PRODAGBI.TXT'].split('\r\n');
    expect(sRecs).toHaveLength(sales.records.length);
    expect(sRecs.every((r) => r.length === recordLength(SALES_LAYOUT))).toBe(true);
    expect(sRecs[0]!.slice(0, 15)).toBe('BG000000000    ');
    expect(files['POKUPKI.TXT'].split('\r\n')).toHaveLength(purchases.records.length);
    expect(files['DEKLAR.TXT']).not.toContain('\r\n');
    expect(files['DEKLAR.TXT'].slice(15, 65).trimEnd()).toBe('ДДС ООД');
    // windows-1251: one byte per character.
    expect(encodeCp1251(files['DEKLAR.TXT'])).toHaveLength(files['DEKLAR.TXT'].length);
  });

  it('the VAT number is checked by format and changed only by the owner or chief accountant', async () => {
    await expect(saveCompanyVatNumber(app, owner, 'not a number')).rejects.toThrow();
  });
});

describe('VIES-декларация (ADR-0021)', () => {
  it('one row per foreign VAT number from the sales ledger; the company address is required', async () => {
    const eu = await withTenant(
      app,
      owner,
      async (c) =>
        (
          await c.query<{ id: string }>(
            `INSERT INTO app.counterparty (office_id, company_id, name, vat_number)
           VALUES ($1, $2, 'Kunde GmbH', 'DE000000001') RETURNING id`,
            [owner.officeId, owner.companyId],
          )
        ).rows[0]!.id,
    );
    for (const [number, net, treatment] of [
      ['0000000300', '500.00', 'zero_icd'],
      ['0000000301', '120.00', 'services_21_2'],
    ] as const) {
      const r = await postVatDocument(
        app,
        owner,
        doc({
          direction: 'sale',
          number,
          counterpartyId: eu,
          lines: [
            {
              accountId: acc['703']!,
              description: 'Износ',
              net,
              treatment,
              rateKey: treatment === 'zero_icd' ? 'vat_rate_zero' : null,
              vat: '0.00',
            },
          ],
        }),
      );
      if (!r.ok) throw new Error(r.problems.join(' '));
    }
    let pkg = await viesPackage(app, owner, periods[3]!);
    expect(pkg.vies.rows.map((r) => [r.vatNumber, r.goods, r.services])).toEqual([
      ['DE000000001', '500.00', '120.00'],
    ]);
    expect(pkg.vies.total).toBe('620.00');
    // Reconciliation with the sales ledger: к3 = 02-15, к5 = 02-17.
    const sales = await vatLedger(app, owner, periods[3]!, 'sales');
    expect([sales.totals['02-15'], sales.totals['02-17']]).toEqual(['500.00', '120.00']);
    expect(pkg.problems).toEqual([
      'Въведете адреса за кореспонденция на фирмата (Настройки на ДДС).',
    ]);
    await saveViesSettings(app, owner, {
      correspondenceAddress: 'гр. София, ул. Тестова 1',
      name: 'Иван Иванов Иванов',
      city: 'София',
      postcode: '1000',
      address: 'ул. Тестова 1',
      capacity: 'R',
    });
    pkg = await viesPackage(app, owner, periods[3]!);
    expect(pkg.problems).toEqual([]);
    expect(pkg.settings.capacity).toBe('R');
  });

  it('no column for the ЕГН; the database refuses a bad postcode; others cannot write', async () => {
    const cols = await admin.query<{ column_name: string }>(
      `SELECT column_name FROM information_schema.columns
       WHERE table_schema = 'app' AND table_name = 'vat_setting'`,
    );
    expect(cols.rows.map((c) => c.column_name).filter((c) => /egn|personal|lnch/i.test(c))).toEqual(
      [],
    );
    const s = {
      correspondenceAddress: 'x',
      name: 'x',
      city: 'x',
      postcode: '10',
      address: 'x',
      capacity: 'R' as const,
    };
    await expect(saveViesSettings(app, owner, s)).rejects.toThrow(/check constraint/);
    const other = await company();
    expect(
      (await viesPackage(app, { ...other, companyId: owner.companyId }, periods[3]!)).vies.rows,
    ).toEqual([]);
  });
});

describe('reconciliation of the ledgers with the VAT accounts (ADR-0022)', () => {
  const side = async (book: 'sales' | 'purchases') => {
    const r = await vatReconciliation(app, owner, periods[3]!);
    expect(r.problems).toEqual([]);
    return r.sides.find((s) => s.book === book)!;
  };

  it('the turnover is that of the trial balance; every difference is explained, none is left', async () => {
    const tb = await trialBalance(app, owner, periods[3]!, 3, 3);
    const row = (code: string) => tb.rows.find((r) => r.code === code)!;
    const sales = await side('sales');
    const purchases = await side('purchases');
    // Reconciliation with the general ledger (CLAUDE.md, rule 5).
    expect(sales.accountTurnover).toBe(
      new Decimal(row('4532').tc).minus(row('4532').td).toFixed(2),
    );
    expect(purchases.accountTurnover).toBe(
      new Decimal(row('4531').td).minus(row('4531').tc).toFixed(2),
    );
    expect(sales.account?.code).toBe('4532');
    expect([sales.difference, sales.items, sales.unexplained]).toEqual(['0.00', [], '0.00']);
    // The purchase posted in March but entered in the May ledger (чл. 72) explains the gap.
    expect(purchases.items).toContainEqual({
      reason: 'осчетоводен този месец, в дневника за 05.' + YEAR,
      ref: 'Документ № 0000000200',
      amount: '10.00',
    });
    expect(purchases.unexplained).toBe('0.00');
  });

  it('a reversal of a document entry shows as such while the document stays in the ledger', async () => {
    const entry = await withTenant(app, owner, async (c) => {
      const id = (
        await c.query<{ entry_id: string }>(
          `SELECT entry_id FROM app.vat_document WHERE number = '0000000100' AND direction = 'sale'`,
        )
      ).rows[0]!.entry_id;
      return (
        await c.query<{ id: string }>('SELECT app.reverse_entry($1, $2) AS id', [id, day(3, 28)])
      ).rows[0]!.id;
    });
    expect(entry).toBeTruthy();
    const sales = await side('sales');
    expect(sales.items).toEqual([
      expect.objectContaining({
        reason: 'сторно на статията на документ № 0000000100 (документът е в дневника)',
        amount: '-40.00',
      }),
    ]);
    expect([sales.difference, sales.unexplained]).toEqual(['-40.00', '0.00']);
  });
});

describe('VIES checks of VAT numbers (ADR-0023)', () => {
  const kunde = () =>
    withTenant(
      app,
      owner,
      async (c) =>
        (await c.query<{ id: string }>(`SELECT id FROM app.counterparty WHERE name = 'Kunde GmbH'`))
          .rows[0]!.id,
    );

  it('keeps every answer, newest first, with the consultation number; errors too', async () => {
    const id = await kunde();
    expect(await counterpartyVatNumber(app, owner, id)).toEqual({
      vatNumber: 'DE000000001',
      companyVatNumber: 'BG000000000',
    });
    await recordVatNumberCheck(app, owner, id, 'DE000000001', {
      status: 'error',
      error: 'VIES не отговори за номера (MS_UNAVAILABLE). Опитайте по-късно.',
    });
    await recordVatNumberCheck(app, owner, id, 'DE000000001', {
      status: 'valid',
      name: 'Kunde GmbH',
      address: null,
      requestDate: '2026-12-10T10:00:00Z',
      requestIdentifier: 'WAPI000TEST',
    });
    const list = await vatNumberChecks(app, owner, id);
    expect(list.map((x) => [x.status, x.requestIdentifier])).toEqual([
      ['valid', 'WAPI000TEST'],
      ['error', null],
    ]);
  });

  it('a stored check is never changed or deleted by the application', async () => {
    const id = await kunde();
    await expect(
      withTenant(app, owner, (c) =>
        c.query(`UPDATE app.vat_number_check SET status = 'invalid' WHERE counterparty_id = $1`, [
          id,
        ]),
      ),
    ).rejects.toThrow(/permission denied/);
    await expect(
      withTenant(app, owner, (c) =>
        c.query('DELETE FROM app.vat_number_check WHERE counterparty_id = $1', [id]),
      ),
    ).rejects.toThrow(/permission denied/);
  });
});

describe('roles and isolation', () => {
  it('payroll and another office see no VAT documents; read-only cannot post', async () => {
    const member = async (role: string): Promise<Ctx> => {
      const userId = randomUUID();
      await admin.query(
        'INSERT INTO auth."user" (id, name, email, "emailVerified") VALUES ($1, $2, $3, true)',
        [userId, 'Т', `${userId}@test.local`],
      );
      const token = randomBytes(16).toString('hex');
      await withTenant(app, owner, (c) =>
        c.query(
          'INSERT INTO app.invitation (office_id, email, role, token_hash, invited_by) VALUES ($1, $2, $3, $4, $5)',
          [
            owner.officeId,
            `${userId}@test.local`,
            role,
            createHash('sha256').update(token).digest(),
            owner.userId,
          ],
        ),
      );
      await withUser(app, userId, (c) => c.query('SELECT app.accept_invitation($1)', [token]));
      await withTenant(app, owner, (c) =>
        c.query('INSERT INTO app.company_access VALUES ($1, $2, $3)', [
          owner.officeId,
          userId,
          owner.companyId,
        ]),
      );
      return { userId, officeId: owner.officeId, companyId: owner.companyId };
    };
    const seen = (ctx: Ctx) =>
      withTenant(app, ctx, async (c) => (await c.query('SELECT 1 FROM app.vat_document')).rowCount);
    expect(await seen(await member('payroll'))).toBe(0);
    const other = await company();
    expect(await seen({ ...other, companyId: owner.companyId })).toBe(0);
    expect(await saveCompanyVatNumber(app, await member('accountant'), 'BG111111111')).toBe(false);
    const checks = (ctx: Ctx) =>
      withTenant(
        app,
        ctx,
        async (c) => (await c.query('SELECT 1 FROM app.vat_number_check')).rowCount,
      );
    expect(await checks(await member('payroll'))).toBe(0);
    expect(await checks({ ...other, companyId: owner.companyId })).toBe(0);
    await expect(
      recordVatNumberCheck(app, await member('read_only'), cp, 'DE000000001', {
        status: 'invalid',
        name: null,
        address: null,
        requestDate: null,
        requestIdentifier: null,
      }),
    ).rejects.toThrow(/row-level security/);
    const ro = await postVatDocument(app, await member('read_only'), doc({ number: 'RO-1' }));
    expect(ro).toMatchObject({
      ok: false,
      problems: [expect.stringMatching(/row-level security/)],
    });
  });
});
