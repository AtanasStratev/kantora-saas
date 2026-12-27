/**
 * Quantities by account (ADR-0066): the database's rules; the reports add up to the lines;
 * a reversal takes the quantity back; it is closed with the year, or carried into the next;
 * VAT documents and the Excel import bring it. Data is fictitious.
 */
import { parseImportWorkbook, type ImportCell } from '@kantora/domain';
import { randomBytes, randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { analyticReport } from './analytic-reports';
import { carryForwardState, runCarryForward } from './carry-forward';
import { applyImport } from './import';
import { accountCard, trialBalance } from './reports';
import { withTenant, withUser, type TenantContext } from './tenant';
import { postVatDocument, saveVatSettings } from './vat';
import { closeYear, openNextYear } from './year-end';

const admin = new pg.Pool({ connectionString: process.env.DATABASE_URL });
const app = new pg.Pool({ connectionString: process.env.APP_DATABASE_URL });
const RATE = `vat_rate_test_${randomBytes(4).toString('hex')}`;
type Ctx = TenantContext & { companyId: string };
let t: Ctx;
let year: number;
let cp: string;
const acc: Record<string, string> = {};

const q = async <R extends pg.QueryResultRow>(sql: string, args: unknown[] = []) =>
  (await withTenant(app, t, (c) => c.query<R>(sql, args))).rows;
const period = async (y: number, m: number) =>
  (
    await q<{ id: string }>(
      `SELECT p.id FROM app.period p JOIN app.fiscal_year f ON f.id = p.fiscal_year_id
       WHERE f.year = $1 AND p.month = $2`,
      [y, m],
    )
  )[0]!.id;

type Line = [string, 'D' | 'C', string, (string | null)?, (string | null)?];
const post = (date: string, lines: Line[]) =>
  withTenant(app, t, async (c) => {
    const id = (
      await c.query<{ id: string }>(
        `INSERT INTO app.journal_entry (office_id, company_id, period_id, entry_date, description, created_by)
         SELECT $1, $2, id, $3, 'Тест', $4 FROM app.period WHERE $3::date BETWEEN start_date AND end_date
         RETURNING id`,
        [t.officeId, t.companyId, date, t.userId],
      )
    ).rows[0]!.id;
    for (const [i, [code, side, amount, quantity, cpId]] of lines.entries()) {
      await c.query(
        `INSERT INTO app.journal_line (office_id, company_id, entry_id, line_no, account_id, side, amount, quantity, counterparty_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
        [
          t.officeId,
          t.companyId,
          id,
          i + 1,
          acc[code],
          side,
          amount,
          quantity ?? null,
          cpId ?? null,
        ],
      );
    }
    await c.query(`UPDATE app.journal_entry SET status = 'posted' WHERE id = $1`, [id]);
    return id;
  });
const report = async (
  code: string,
  m1 = 1,
  m2 = 12,
  y = year,
  by: 'total' | 'counterparty' = 'total',
) => analyticReport(app, t, acc[code]!, by, await period(y, m2), m1, m2);

beforeAll(async () => {
  const userId = randomUUID();
  await admin.query(
    'INSERT INTO auth."user" (id, name, email, "emailVerified") VALUES ($1, $2, $3, true)',
    [userId, 'Т', `${userId}@test.local`],
  );
  const officeId = await withUser(
    app,
    userId,
    async (c) =>
      (await c.query<{ id: string }>(`SELECT app.register_office('Количества') AS id`)).rows[0]!.id,
  );
  const companyId = await withTenant(
    app,
    { userId, officeId },
    async (c) =>
      (await c.query<{ id: string }>(`SELECT app.create_company('Количества ООД') AS id`)).rows[0]!
        .id,
  );
  t = { userId, officeId, companyId };
  year = (await q<{ year: number }>('SELECT max(year) AS year FROM app.fiscal_year'))[0]!.year;
  for (const [code, unit, closes] of [
    ['123', null, false],
    ['302', 'кг', false],
    ['401', null, false],
    ['453', null, false],
    ['601', 'кг', true],
  ] as const) {
    acc[code] = (
      await q<{ id: string }>(
        `INSERT INTO app.account (office_id, company_id, code, name, quantity_unit, closes_at_year_end)
         VALUES ($1, $2, $3, $3 || ' тест', $4, $5) RETURNING id`,
        [officeId, companyId, code, unit, closes],
      )
    )[0]!.id;
  }
  cp = (
    await q<{ id: string }>(
      `INSERT INTO app.counterparty (office_id, company_id, name) VALUES ($1, $2, 'Доставчик') RETURNING id`,
      [officeId, companyId],
    )
  )[0]!.id;
  const c = await admin.connect();
  try {
    await c.query('BEGIN');
    await c.query(`SELECT set_config('app.system_actor', 'test', true)`);
    await c.query(
      `INSERT INTO app.legal_parameter (key, value_numeric, valid_from, source_url, source_ref, verified_at)
       VALUES ($1, 20, '2020-01-01', 'test', 'test', now())`,
      [RATE],
    );
    await c.query('COMMIT');
  } finally {
    c.release();
  }
});
afterAll(async () => {
  const c = await admin.connect();
  await c.query('BEGIN');
  await c.query(`SELECT set_config('app.system_actor', 'test', true)`);
  await c.query('DELETE FROM app.legal_parameter WHERE key = $1', [RATE]);
  await c.query('COMMIT');
  c.release();
  await Promise.all([admin.end(), app.end()]);
});

describe('what the database keeps', () => {
  it('a quantity only on an account with a unit, never zero', async () => {
    await expect(
      post(`${year}-01-05`, [
        ['401', 'D', '1.00', '5'],
        ['123', 'C', '1.00'],
      ]),
    ).rejects.toThrow('Ред 1: сметката не води количества.');
    await expect(
      post(`${year}-01-05`, [
        ['302', 'D', '1.00', '0'],
        ['123', 'C', '1.00'],
      ]),
    ).rejects.toThrow('journal_line_quantity_check');
  });

  it('entries, a value-only line and a reversal: the reports add up to the lines', async () => {
    await post(`${year}-01-10`, [
      ['302', 'D', '100.00', '50.5', cp],
      ['401', 'C', '100.00'],
    ]);
    const second = await post(`${year}-02-10`, [
      ['302', 'D', '40.00', '20', cp],
      ['401', 'C', '40.00'],
    ]);
    await post(`${year}-03-10`, [
      ['601', 'D', '60.00', '30.25'],
      ['302', 'C', '60.00', '30.25'],
    ]);
    // A later discount changes the value only.
    await post(`${year}-03-15`, [
      ['401', 'D', '5.00'],
      ['302', 'C', '5.00'],
    ]);
    const r = await report('302', 2, 3);
    expect(r.reconciled).toBe(true);
    expect(r.withoutQuantity).toBe(1);
    expect(r.rows).toHaveLength(1);
    expect(r.totals).toMatchObject({
      opening: '100.00',
      closing: '75.00',
      qty_opening: '50.5',
      qty_debit: '20',
      qty_credit: '30.25',
      qty_closing: '40.25',
    });
    // By counterparty: the same totals, split; the value is that of the trial balance.
    const byCp = await report('302', 2, 3, year, 'counterparty');
    expect(byCp.totals).toEqual(r.totals);
    expect(byCp.rows.map((x) => [x.counterparty_id, x.qty_closing])).toEqual([
      [cp, '70.5'],
      [null, '-30.25'],
    ]);
    const tb = await trialBalance(app, t, await period(year, 3), 2, 3);
    expect(tb.rows.find((x) => x.code === '302')?.cd).toBe('75.00');
    const card = await accountCard(app, t, acc['302']!, await period(year, 3), 2, 3);
    expect(card.lines.map((l) => [l.quantity, Number(l.running_quantity)])).toEqual([
      ['20.0000', 70.5],
      ['30.2500', 40.25],
      [null, 40.25],
    ]);
    expect(Number(card.closingQuantity)).toBe(40.25);

    await q('SELECT app.reverse_entry($1, $2)', [second, `${year}-03-20`]);
    expect((await report('302')).totals.qty_closing).toBe('20.25');
  });

  it('the unit stays while there are quantities in it; another account is free', async () => {
    const set = (code: string, unit: string | null) =>
      q('UPDATE app.account SET quantity_unit = $2 WHERE id = $1', [acc[code], unit]);
    await expect(set('302', 'л')).rejects.toThrow('мярката не се променя');
    await expect(set('302', null)).rejects.toThrow('мярката не се променя');
    await set('123', 'бр.');
    await set('123', null);
    // An account of stock items has its quantities in the stock module, both ways round.
    await expect(
      q(
        `INSERT INTO app.stock_item (office_id, company_id, code, name, inventory_type, uom_code, account_id)
         VALUES ($1, $2, 'А1', 'Артикул', '10', 'KGM', $3)`,
        [t.officeId, t.companyId, acc['302']],
      ),
    ).rejects.toThrow('артикулите искат друга сметка');
  });
});

describe('documents and import', () => {
  it('a purchase and its credit note move the quantity in and out', async () => {
    await saveVatSettings(app, t, {
      inputVatAccountId: acc['453']!,
      outputVatAccountId: acc['453']!,
      supplierAccountId: acc['401']!,
      customerAccountId: acc['401']!,
    });
    const doc = (
      kind: 'invoice' | 'credit_note',
      number: string,
      relatedId: string | null,
      accountId = acc['302']!,
    ) =>
      postVatDocument(app, t, {
        direction: 'purchase',
        kind,
        number,
        issueDate: `${year}-04-05`,
        taxEventDate: `${year}-04-05`,
        counterpartyId: cp,
        relatedId,
        lines: [
          {
            accountId,
            description: 'Метал',
            net: '100.00',
            treatment: 'full_credit',
            rateKey: RATE,
            vat: '20.00',
            quantity: '12.5',
          },
        ],
      });
    const inv = await doc('invoice', '1', null);
    if (!inv.ok) throw new Error(inv.problems.join());
    expect((await report('302', 4, 4)).totals.qty_debit).toBe('12.5');
    const line = await q<{ quantity: string; unit: string }>(
      'SELECT quantity::text, unit FROM app.vat_document_line WHERE document_id = $1',
      [inv.documentId],
    );
    expect(line).toEqual([{ quantity: '12.5000', unit: 'кг' }]);
    expect((await doc('credit_note', '2', inv.documentId)).ok).toBe(true);
    expect((await report('302', 4, 4)).totals).toMatchObject({
      qty_credit: '12.5',
      closing: '35.00',
    });
    expect(await doc('invoice', '3', null, acc['123'])).toEqual({
      ok: false,
      problems: ['Ред 1: сметка 123 не води количества.'],
    });
  });

  it('the Excel template brings units and quantities', async () => {
    const row = (...v: string[]) => v.map((value): ImportCell => ({ type: 'text', value }));
    const parsed = parseImportWorkbook([
      {
        name: 'Сметки',
        rows: [row('Код', 'Наименование', 'Мярка'), row('303', 'Продукция', 'бр.')],
      },
      {
        name: 'Статии',
        rows: [
          row('Статия', 'Дата', 'Сметка', 'Дебит', 'Кредит', 'Количество'),
          row('1', `05.05.${year}`, '303', '10,00', '', '3,5'),
          row('1', `05.05.${year}`, '123', '', '10,00', ''),
        ],
      },
    ]);
    expect(parsed.issues).toEqual([]);
    const r = await applyImport(app, t, parsed, {
      commit: true,
      fileName: 'т.xlsx',
      sha256: randomBytes(32).toString('hex'),
      openingYear: null,
    });
    expect(r.ok).toBe(true);
    acc['303'] = (await q<{ id: string }>(`SELECT id FROM app.account WHERE code = '303'`))[0]!.id;
    expect((await report('303')).totals.qty_closing).toBe('3.5');
  });
});

describe('the end of the year', () => {
  it('closes the quantity of expenses with their value and carries the rest', async () => {
    const dec = await period(year, 12);
    const before = await report('302');
    const closed = await closeYear(app, t, dec, acc['123']!);
    if (!closed.ok) throw new Error(closed.error);
    expect((await report('601')).totals).toMatchObject({ closing: '0.00', qty_closing: '0' });
    const opened = await openNextYear(app, t, dec);
    if (!opened.ok) throw new Error(opened.error);
    expect((await carryForwardState(app, t, dec))?.quantityOnly).toEqual([]);
    const run = await runCarryForward(app, t, dec);
    if (!run.ok) throw new Error(run.error);
    const next = await report('302', 1, 1, year + 1, 'counterparty');
    expect(next.totals.qty_opening).toBe(before.totals.qty_closing);
    expect(next.totals.opening).toBe(before.totals.closing);
    // Per counterparty too, also where the value and the quantity have different signs.
    const old = await report('302', 1, 12, year, 'counterparty');
    expect(next.rows.map((x) => [x.counterparty_id, x.opening, x.qty_opening])).toEqual(
      old.rows.map((x) => [x.counterparty_id, x.closing, x.qty_closing]),
    );
    expect((await report('601', 1, 1, year + 1)).rows).toEqual([]);

    // A later quantity in the old year makes the carry-forward out of date.
    expect((await carryForwardState(app, t, dec))?.run?.stale).toBe(false);
    await post(`${year}-12-31`, [
      ['302', 'D', '1.00', '1'],
      ['302', 'C', '1.00', '2'],
    ]);
    expect((await carryForwardState(app, t, dec))?.run?.stale).toBe(true);
  });
});
