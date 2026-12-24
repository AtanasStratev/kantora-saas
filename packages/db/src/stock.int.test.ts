/**
 * Minimal warehouse in the DATABASE (migration 20261225120000, ADR-0056): the method, items
 * against the NRA nomenclatures, movements valued by FIFO and posted with their entry,
 * stock never below zero, date order, annulment, immutability, locked periods, the stock
 * summary and the stock values RECONCILED WITH THE LEDGER, roles and isolation.
 * Names and codes are fictitious.
 */
import Decimal from 'decimal.js';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { trialBalance } from './reports';
import { parseStockWorkbook, type ImportCell } from '@kantora/domain';
import {
  annulStockMovement,
  applyStockImport,
  postStockMovement,
  saveStockItem,
  saveWarehouse,
  setStockMethod,
  stockMovementLines,
  stockMovements,
  stockReconciliation,
  stockSummaryFor,
  type StockMovementInput,
} from './stock';
import { withTenant, withUser, type TenantContext } from './tenant';

const admin = new pg.Pool({ connectionString: process.env.DATABASE_URL });
const app = new pg.Pool({ connectionString: process.env.APP_DATABASE_URL });
const YEAR = Math.max(new Date().getFullYear(), 2026);
const day = (m: number, d: number) =>
  `${YEAR}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;

const t = (value: string): ImportCell => ({ type: 'text', value });

type Ctx = TenantContext & { companyId: string };
let owner: Ctx;
const acc: Record<string, string> = {};
let periods: Record<number, string> = {};
let w1: string;
let w2: string;
let item: string;
let item2: string;
let supplier: string;

async function user(): Promise<string> {
  const userId = randomUUID();
  await admin.query(
    'INSERT INTO auth."user" (id, name, email, "emailVerified") VALUES ($1, $2, $3, true)',
    [userId, 'Т', `${userId}@test.local`],
  );
  return userId;
}

async function company(): Promise<Ctx> {
  const userId = await user();
  const officeId = await withUser(
    app,
    userId,
    async (c) =>
      (await c.query<{ id: string }>(`SELECT app.register_office('Склад') AS id`)).rows[0]!.id,
  );
  const companyId = await withTenant(
    app,
    { userId, officeId },
    async (c) =>
      (await c.query<{ id: string }>(`SELECT app.create_company('Склад ООД') AS id`)).rows[0]!.id,
  );
  return { userId, officeId, companyId };
}

async function member(role: string): Promise<Ctx> {
  const userId = await user();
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
}

const mv = (over: Partial<StockMovementInput>): StockMovementInput => ({
  date: day(3, 2),
  type: '10',
  warehouseId: w1,
  toWarehouseId: null,
  counterpartyId: null,
  documentType: null,
  documentNumber: null,
  documentDate: null,
  description: '',
  contraAccountId: null,
  lines: [],
  ...over,
});

const ok = async (p: ReturnType<typeof postStockMovement>) => {
  const r = await p;
  if (!r.ok) throw new Error(r.problems.join(' '));
  return r;
};

beforeAll(async () => {
  owner = await company();
  await withTenant(app, owner, async (c) => {
    for (const [code, needs] of [
      ['304', false],
      ['302', false],
      ['401', true],
      ['702', false],
      ['601', false],
      ['123', false],
    ] as const) {
      acc[code] = (
        await c.query<{ id: string }>(
          `INSERT INTO app.account (office_id, company_id, code, name, needs_counterparty)
           VALUES ($1, $2, $3, $4, $5) RETURNING id`,
          [owner.officeId, owner.companyId, code, `Сметка ${code}`, needs],
        )
      ).rows[0]!.id;
    }
    supplier = (
      await c.query<{ id: string }>(
        `INSERT INTO app.counterparty (office_id, company_id, name, eik) VALUES ($1, $2, 'Доставчик', '999900001') RETURNING id`,
        [owner.officeId, owner.companyId],
      )
    ).rows[0]!.id;
    periods = Object.fromEntries(
      (await c.query<{ id: string; month: number }>('SELECT id, month FROM app.period')).rows.map(
        (p) => [p.month, p.id],
      ),
    );
  });
  const a = await saveWarehouse(app, owner, null, { code: 'С1', name: 'Основен склад' });
  const b = await saveWarehouse(app, owner, null, { code: 'С2', name: 'Магазин' });
  if (!a.ok || !b.ok) throw new Error('warehouse');
  w1 = a.id;
  w2 = b.id;
  const i = await saveStockItem(app, owner, null, {
    code: 'A-1',
    name: 'Стока А',
    inventoryType: '30',
    uomCode: 'H87',
    commodityCode: '0',
    productGroup: null,
    accountId: acc['304']!,
  });
  const j = await saveStockItem(app, owner, null, {
    code: 'M-1',
    name: 'Материал М',
    inventoryType: '10',
    uomCode: 'KGM',
    commodityCode: '0',
    productGroup: 'Суровини',
    accountId: acc['302']!,
  });
  if (!i.ok || !j.ok)
    throw new Error(i.ok ? (j as { problems: string[] }).problems[0] : i.problems[0]);
  item = i.id;
  item2 = j.id;
});
afterAll(async () => {
  await Promise.all([admin.end(), app.end()]);
});

describe('items and setting', () => {
  it('units and CN codes must exist in the NRA nomenclatures; the account must be postable', async () => {
    const base = {
      code: 'X-1',
      name: 'Х',
      inventoryType: '30',
      uomCode: 'H87',
      commodityCode: '0',
      productGroup: null,
      accountId: acc['304']!,
    };
    const badUom = await saveStockItem(app, owner, null, { ...base, uomCode: 'ZZZ9' });
    expect(badUom.ok ? '' : badUom.problems[0]).toMatch(/номенклатурата на мерните единици/);
    const badCn = await saveStockItem(app, owner, null, { ...base, commodityCode: '00000001' });
    expect(badCn.ok ? '' : badCn.problems[0]).toMatch(/Комбинираната номенклатура/);
    const dup = await saveStockItem(app, owner, null, { ...base, code: 'A-1' });
    expect(dup.ok ? '' : dup.problems[0]).toMatch(/вече съществува/);
  });

  it('nothing is posted before the method is chosen', async () => {
    const r = await postStockMovement(
      app,
      owner,
      mv({ lines: [{ itemId: item, quantity: '1', value: '1.00' }] }),
    );
    expect(r.ok ? '' : r.problems[0]).toMatch(/метод за оценка/);
    expect((await setStockMethod(app, owner, 'fifo')).ok).toBe(true);
  });
});

describe('movements (FIFO)', () => {
  it('opening stock, receipts and an issue post their entries with FIFO values', async () => {
    await ok(
      postStockMovement(
        app,
        owner,
        mv({
          date: day(3, 1),
          type: 'opening',
          lines: [
            { itemId: item, quantity: '10', value: '20.00' },
            { itemId: item2, quantity: '2.5', value: '5.00' },
          ],
        }),
      ),
    );
    // The opening stock is in the ledger through the opening entry, not through the warehouse.
    await withTenant(app, owner, async (c) => {
      const e = await c.query<{ id: string }>(
        `INSERT INTO app.journal_entry (office_id, company_id, period_id, entry_date, description, created_by)
         VALUES ($1, $2, $3, $4, 'Начални салда', $5) RETURNING id`,
        [owner.officeId, owner.companyId, periods[3], day(3, 1), owner.userId],
      );
      const id = e.rows[0]!.id;
      for (const [n, a, side, amount] of [
        [1, '304', 'D', '20.00'],
        [2, '302', 'D', '5.00'],
        [3, '123', 'C', '25.00'],
      ] as const) {
        await c.query(
          `INSERT INTO app.journal_line (office_id, company_id, entry_id, line_no, account_id, side, amount)
           VALUES ($1, $2, $3, $4, $5, $6, $7)`,
          [owner.officeId, owner.companyId, id, n, acc[a], side, amount],
        );
      }
      await c.query(`UPDATE app.journal_entry SET status = 'posted' WHERE id = $1`, [id]);
    });

    const noCp = await postStockMovement(
      app,
      owner,
      mv({
        date: day(3, 2),
        contraAccountId: acc['401']!,
        lines: [{ itemId: item, quantity: '10', value: '30.00' }],
      }),
    );
    expect(noCp.ok).toBe(false); // 401 needs a counterparty: the journal's own check

    const rec = await ok(
      postStockMovement(
        app,
        owner,
        mv({
          date: day(3, 2),
          contraAccountId: acc['401']!,
          counterpartyId: supplier,
          documentType: 'Фактура',
          documentNumber: '0000000101',
          documentDate: day(3, 2),
          lines: [{ itemId: item, quantity: '10', value: '30.00' }],
        }),
      ),
    );
    expect(rec.number).toBe(2);

    const sale = await ok(
      postStockMovement(
        app,
        owner,
        mv({
          date: day(3, 5),
          type: '30',
          contraAccountId: acc['702']!,
          lines: [{ itemId: item, quantity: '15', value: null }],
        }),
      ),
    );
    const lines = await withTenant(app, owner, (c) => stockMovementLines(c, sale.movementId));
    // 10 × 2,00 + 5 × 3,00
    expect(lines[0]).toMatchObject({ quantity: '15.000000', value: '35.00' });
    const tb = await trialBalance(app, owner, periods[3]!, 3, 3);
    const row = (code: string) => tb.rows.find((r) => r.code === code)!;
    expect(row('702').td).toBe('35.00');
    expect(row('304').tc).toBe('35.00');
    expect(row('304').td).toBe('50.00'); // opening entry 20,00 + receipt 30,00
  });

  it('a transfer moves quantity and value and posts nothing; materials are issued to production', async () => {
    await ok(
      postStockMovement(
        app,
        owner,
        mv({
          date: day(3, 10),
          type: '80',
          toWarehouseId: w2,
          lines: [{ itemId: item, quantity: '2', value: null }],
        }),
      ),
    );
    await ok(
      postStockMovement(
        app,
        owner,
        mv({
          date: day(3, 10),
          type: '70',
          contraAccountId: acc['601']!,
          lines: [{ itemId: item2, quantity: '1', value: null }],
        }),
      ),
    );
    const list = await withTenant(app, owner, (c) => stockMovements(c, day(3, 1), day(3, 31)));
    expect(list.map((m) => [m.number, m.movement_type, m.value])).toEqual([
      [1, 'opening', '25.00'],
      [2, '10', '30.00'],
      [3, '30', '35.00'],
      [4, '80', '6.00'],
      [5, '70', '2.00'],
    ]);
    expect(list[3]!.entry_number).toBeNull();
  });

  it('never below zero, and the message says how much there is', async () => {
    const r = await postStockMovement(
      app,
      owner,
      mv({
        date: day(3, 11),
        type: '30',
        warehouseId: w2,
        lines: [{ itemId: item, quantity: '3', value: null }],
      }),
    );
    expect(r.ok ? '' : r.problems[0]).toMatch(/^Ред 1: Наличността към .* е 2, а се изписват 3\.$/);
  });

  it('movements go in date order: nothing before a later issue of the same item', async () => {
    const r = await postStockMovement(
      app,
      owner,
      mv({ date: day(3, 4), lines: [{ itemId: item, quantity: '1', value: '9.00' }] }),
    );
    expect(r.ok ? '' : r.problems[0]).toMatch(/по-късно изписване \(№ 3 от/);
  });

  it('the stock summary and the stock values reconcile with the ledger', async () => {
    const sum = await withTenant(app, owner, (c) => stockSummaryFor(c, day(3, 1), day(3, 31)));
    expect(
      sum.map((r) => [
        r.item_code,
        r.warehouse_code,
        r.openingQty,
        r.inQty,
        r.outQty,
        r.closingQty,
        r.closingValue,
      ]),
    ).toEqual([
      ['A-1', 'С1', '10.000000', '10.000000', '17.000000', '3.000000', '9.00'],
      ['A-1', 'С2', '0.000000', '2.000000', '0.000000', '2.000000', '6.00'],
      ['M-1', 'С1', '2.500000', '0.000000', '1.000000', '1.500000', '3.00'],
    ]);
    const rec = await withTenant(app, owner, (c) => stockReconciliation(c, day(3, 31)));
    expect(rec.map((r) => [r.code, r.stock, r.ledger, r.difference])).toEqual([
      ['302', '3.00', '3.00', '0.00'],
      ['304', '15.00', '15.00', '0.00'],
    ]);
    // Closing value per account = closing balance in the trial balance.
    const tb = await trialBalance(app, owner, periods[3]!, 3, 3);
    for (const code of ['302', '304'] as const) {
      const closing = sum
        .filter((r) => r.account_id === acc[code])
        .reduce((s, r) => s.plus(r.closingValue), new Decimal(0));
      expect(tb.rows.find((r) => r.code === code)!.cd).toBe(closing.toFixed(2));
    }
  });

  it('a movement without a contra account shows up as a difference', async () => {
    await ok(
      postStockMovement(
        app,
        owner,
        mv({ date: day(3, 20), lines: [{ itemId: item2, quantity: '1', value: '4.00' }] }),
      ),
    );
    const rec = await withTenant(app, owner, (c) => stockReconciliation(c, day(3, 31)));
    expect(rec.find((r) => r.code === '302')).toMatchObject({
      stock: '7.00',
      ledger: '3.00',
      difference: '4.00',
    });
  });

  it('annulment: blocked by a later issue; reverses the entry; the method is then fixed', async () => {
    const list = await withTenant(app, owner, (c) => stockMovements(c, day(3, 1), day(3, 31)));
    const receipt = list.find((m) => m.number === 2)!.id;
    const blocked = await annulStockMovement(app, owner, receipt);
    expect(blocked.ok ? '' : blocked.problems[0]).toMatch(/анулирайте първо него/);

    const last = list.find((m) => m.number === 6)!.id;
    expect((await annulStockMovement(app, owner, last)).ok).toBe(true);
    const sale = list.find((m) => m.number === 3)!.id;
    expect((await annulStockMovement(app, owner, list.find((m) => m.number === 5)!.id)).ok).toBe(
      true,
    );
    expect((await annulStockMovement(app, owner, list.find((m) => m.number === 4)!.id)).ok).toBe(
      true,
    );
    expect((await annulStockMovement(app, owner, sale)).ok).toBe(true);
    const again = await annulStockMovement(app, owner, sale);
    expect(again.ok ? '' : again.problems[0]).toMatch(/вече е анулирано/);

    const rec = await withTenant(app, owner, (c) => stockReconciliation(c, day(3, 31)));
    expect(rec.map((r) => [r.code, r.stock, r.ledger])).toEqual([
      ['302', '5.00', '5.00'],
      ['304', '50.00', '50.00'],
    ]);
    const change = await setStockMethod(app, owner, 'weighted_average');
    expect(change.ok ? '' : change.problems[0]).toMatch(/не се сменя/);
  });

  it('item account and unit are fixed once it has movements', async () => {
    const r = await saveStockItem(app, owner, item, {
      code: 'A-1',
      name: 'Стока А (ново име)',
      inventoryType: '30',
      uomCode: 'KGM',
      commodityCode: '0',
      productGroup: null,
      accountId: acc['304']!,
    });
    expect(r.ok ? '' : r.problems[0]).toMatch(/не се сменят/);
  });

  it('immutable: no change, no delete, no line added later', async () => {
    const [m] = await withTenant(app, owner, (c) => stockMovements(c, day(3, 2), day(3, 2)));
    await expect(
      withTenant(app, owner, (c) =>
        c.query(`UPDATE app.stock_movement SET description = 'х' WHERE id = $1`, [m!.id]),
      ),
    ).rejects.toThrow(/не се променя/);
    await expect(
      withTenant(app, owner, (c) =>
        c.query('DELETE FROM app.stock_movement WHERE id = $1', [m!.id]),
      ),
    ).rejects.toThrow(/permission denied/);
    await expect(
      withTenant(app, owner, (c) =>
        c.query(
          `INSERT INTO app.stock_movement_line (office_id, company_id, movement_id, line_no, item_id, quantity, value)
           VALUES ($1, $2, $3, 9, $4, 1, 1)`,
          [owner.officeId, owner.companyId, m!.id, item],
        ),
      ),
    ).rejects.toThrow(/не се добавят редове/);
  });

  it('a locked period takes no movement and no annulment', async () => {
    await ok(
      postStockMovement(
        app,
        owner,
        mv({ date: day(4, 2), lines: [{ itemId: item, quantity: '1', value: '1.00' }] }),
      ),
    );
    const id = (await withTenant(app, owner, (c) => stockMovements(c, day(4, 2), day(4, 2))))[0]!
      .id;
    await withTenant(app, owner, (c) =>
      c.query('UPDATE app.period SET locked_at = now(), locked_by = $2 WHERE id = $1', [
        periods[4],
        owner.userId,
      ]),
    );
    try {
      const r = await postStockMovement(
        app,
        owner,
        mv({ date: day(4, 3), lines: [{ itemId: item, quantity: '1', value: '1.00' }] }),
      );
      expect(r.ok ? '' : r.problems[0]).toMatch(/заключен/);
      const a = await annulStockMovement(app, owner, id);
      expect(a.ok ? '' : a.problems[0]).toMatch(/заключен/);
    } finally {
      await withTenant(app, owner, (c) =>
        c.query('UPDATE app.period SET locked_at = NULL, locked_by = NULL WHERE id = $1', [
          periods[4],
        ]),
      );
    }
  });
});

describe('roles and isolation', () => {
  it('read-only cannot post; payroll and another company see nothing', async () => {
    const ro = await postStockMovement(
      app,
      await member('read_only'),
      mv({ date: day(4, 5), lines: [{ itemId: item, quantity: '1', value: '1.00' }] }),
    );
    expect(ro.ok).toBe(false);
    const seen = (ctx: Ctx) =>
      withTenant(app, ctx, async (c) => {
        let n = 0;
        for (const t of [
          'stock_setting',
          'warehouse',
          'stock_item',
          'stock_movement',
          'stock_movement_line',
        ]) {
          n += (await c.query(`SELECT 1 FROM app.${t}`)).rowCount ?? 0;
        }
        return n;
      });
    expect(await seen(owner)).toBeGreaterThan(0);
    expect(await seen(await member('payroll'))).toBe(0);
    const other = await company();
    expect(await seen(other)).toBe(0);
    expect(await seen({ ...other, companyId: owner.companyId })).toBe(0);
    const foreign = await saveWarehouse(app, other, w1, { code: 'Х', name: 'Чужд' });
    expect(foreign.ok).toBe(false);
  });
});

describe('import from Excel', () => {
  it('preview writes nothing; the import adds warehouses, items and the opening stock; problems by row', async () => {
    const co = await company();
    await withTenant(app, co, (c) =>
      c.query(
        `INSERT INTO app.account (office_id, company_id, code, name) VALUES ($1, $2, '304', 'Стоки')`,
        [co.officeId, co.companyId],
      ),
    );
    const parsed = parseStockWorkbook([
      {
        name: 'Складове',
        rows: [
          ['Код', 'Наименование'],
          ['С1', 'Основен'],
        ].map((r) => r.map(t)),
      },
      {
        name: 'Артикули',
        rows: [
          ['Код', 'Наименование', 'Вид запас', 'Мярка', 'Сметка'],
          ['A-1', 'Стока А', 'Стоки', 'H87', '304'],
          ['B-1', 'Стока Б', '30', 'KGM', '304'],
        ].map((r) => r.map(t)),
      },
      {
        name: 'Начални наличности',
        rows: [
          ['Склад', 'Артикул', 'Количество', 'Стойност'],
          ['С1', 'A-1', '4', '10,00'],
          ['С1', 'B-1', '1,5', '3,30'],
        ].map((r) => r.map(t)),
      },
    ]);
    expect(parsed.issues).toEqual([]);
    const date = day(1, 1);
    const noMethod = await applyStockImport(app, co, parsed, { date, commit: false });
    expect(noMethod.ok ? [] : noMethod.issues.map((i) => i.message)).toEqual([
      'Първо изберете метод за оценка на запасите.',
    ]);
    await setStockMethod(app, co, 'weighted_average');

    const preview = await applyStockImport(app, co, parsed, { date, commit: false });
    expect(preview).toEqual({
      ok: true,
      committed: false,
      summary: {
        warehouses: { added: 1, existing: 0 },
        items: { added: 2, existing: 0 },
        opening: { movements: 1, lines: 2, value: '13.30' },
      },
    });
    const count = () =>
      withTenant(app, co, async (c) => (await c.query('SELECT 1 FROM app.stock_item')).rowCount);
    expect(await count()).toBe(0);

    const done = await applyStockImport(app, co, parsed, { date, commit: true });
    expect(done.ok && done.committed).toBe(true);
    expect(await count()).toBe(2);
    const sum = await withTenant(app, co, (c) => stockSummaryFor(c, date, day(1, 31)));
    expect(sum.map((r) => [r.item_code, r.openingQty, r.openingValue])).toEqual([
      ['A-1', '4.000000', '10.00'],
      ['B-1', '1.500000', '3.30'],
    ]);

    const bad = await applyStockImport(
      app,
      co,
      parseStockWorkbook([
        {
          name: 'Артикули',
          rows: [
            ['Код', 'Наименование', 'Вид запас', 'Мярка', 'Сметка'],
            ['A-1', 'вече има', '30', 'H87', '304'],
            ['C-1', 'Х', '30', 'ZZZ9', '304'],
            ['D-1', 'Х', '99', 'H87', '304'],
            ['E-1', 'Х', '30', 'H87', '999'],
          ].map((r) => r.map(t)),
        },
      ]),
      { date, commit: true },
    );
    expect(bad.ok).toBe(false);
    if (!bad.ok) {
      expect(bad.summary.items.existing).toBe(1);
      expect(bad.issues.map((i) => [i.row, i.message.slice(0, 30)])).toEqual([
        [3, 'Мярката ZZZ9 я няма в номенкла'],
        [4, 'Видът запас „99“ го няма в ном'],
        [5, 'Сметка 999 я няма в сметкоплан'],
      ]);
    }
  });
});
