import Decimal from 'decimal.js';
import {
  STOCK_IMPORT,
  stockMovementType,
  stockSummary,
  valueStock,
  type ImportedOpening,
  type ImportIssue,
  type ParsedStockImport,
  type StockDirection,
  type StockLine,
  type StockMethod,
  type StockMonthRow,
} from '@kantora/domain';
import { DatabaseError, type Pool, type PoolClient } from 'pg';
import type { ReportTenant } from './reports';
import { withTenant } from './tenant';

/**
 * Minimal warehouse (phase 8 step 4, migration 20261225120000, ADR-0056): the method,
 * warehouses, items, movements posted with their entry in ONE transaction, annulment,
 * the monthly stock summary and the reconciliation of stock values with the ledger.
 * Posting takes a lock on the company's stock setting, so numbers have no gaps and the
 * valuation sees every earlier movement.
 */

export type StockRefusal = { ok: false; problems: string[] };
class Refused extends Error {}

const dbProblem = (err: unknown): string | null =>
  err instanceof DatabaseError && ['23514', '22023', '42501', 'P0001'].includes(err.code ?? '')
    ? err.message
    : err instanceof DatabaseError && err.code === '23505'
      ? 'Такъв код вече съществува.'
      : null;

async function guarded<T>(run: () => Promise<T>): Promise<T | StockRefusal> {
  try {
    return await run();
  } catch (err) {
    if (err instanceof Refused) return { ok: false, problems: [err.message] };
    const p = dbProblem(err);
    if (p) return { ok: false, problems: [p] };
    throw err;
  }
}

// ---------------------------------------------------------------------------
// Setting, warehouses, items
// ---------------------------------------------------------------------------

export async function stockMethod(c: PoolClient): Promise<StockMethod | null> {
  const r = await c.query<{ method: StockMethod }>('SELECT method FROM app.stock_setting');
  return r.rows[0]?.method ?? null;
}

export async function setStockMethod(
  pool: Pool,
  tenant: ReportTenant,
  method: StockMethod,
): Promise<{ ok: true } | StockRefusal> {
  return guarded(() =>
    withTenant(pool, tenant, async (c) => {
      await c.query(
        `INSERT INTO app.stock_setting (office_id, company_id, method) VALUES ($1, $2, $3)
         ON CONFLICT (company_id) DO UPDATE SET method = EXCLUDED.method, updated_at = now()
         WHERE app.stock_setting.method IS DISTINCT FROM EXCLUDED.method`,
        [tenant.officeId, tenant.companyId, method],
      );
      return { ok: true as const };
    }),
  );
}

export type Warehouse = { id: string; code: string; name: string; is_active: boolean };

export async function warehouses(c: PoolClient): Promise<Warehouse[]> {
  return (
    await c.query<Warehouse>(
      'SELECT id, code, name, is_active FROM app.warehouse ORDER BY code COLLATE "C"',
    )
  ).rows;
}

export type WarehouseInput = { code: string; name: string; isActive?: boolean };

export async function saveWarehouse(
  pool: Pool,
  tenant: ReportTenant,
  id: string | null,
  input: WarehouseInput,
): Promise<{ ok: true; id: string } | StockRefusal> {
  return guarded(() =>
    withTenant(pool, tenant, async (c) => {
      const r = id
        ? await c.query<{ id: string }>(
            'UPDATE app.warehouse SET code = $2, name = $3, is_active = $4 WHERE id = $1 RETURNING id',
            [id, input.code.trim(), input.name.trim(), input.isActive ?? true],
          )
        : await c.query<{ id: string }>(
            `INSERT INTO app.warehouse (office_id, company_id, code, name) VALUES ($1, $2, $3, $4) RETURNING id`,
            [tenant.officeId, tenant.companyId, input.code.trim(), input.name.trim()],
          );
      const row = r.rows[0];
      if (!row) throw new Refused('Складът не е намерен.');
      return { ok: true as const, id: row.id };
    }),
  );
}

export type StockItem = {
  id: string;
  code: string;
  name: string;
  inventory_type: string;
  uom_code: string;
  commodity_code: string;
  product_group: string | null;
  account_id: string;
  account_code: string;
  is_active: boolean;
};

export async function stockItems(c: PoolClient): Promise<StockItem[]> {
  return (
    await c.query<StockItem>(
      `SELECT i.id, i.code, i.name, i.inventory_type, i.uom_code, i.commodity_code, i.product_group,
              i.account_id, a.code AS account_code, i.is_active
       FROM app.stock_item i JOIN app.account a ON a.id = i.account_id
       ORDER BY i.code COLLATE "C"`,
    )
  ).rows;
}

export type StockItemInput = {
  code: string;
  name: string;
  inventoryType: string;
  uomCode: string;
  commodityCode: string;
  productGroup: string | null;
  accountId: string;
  isActive?: boolean;
};

export async function saveStockItem(
  pool: Pool,
  tenant: ReportTenant,
  id: string | null,
  input: StockItemInput,
): Promise<{ ok: true; id: string } | StockRefusal> {
  return guarded(() =>
    withTenant(pool, tenant, async (c) => insertOrUpdateItem(c, tenant, id, input)),
  );
}

export async function insertOrUpdateItem(
  c: PoolClient,
  tenant: ReportTenant,
  id: string | null,
  input: StockItemInput,
): Promise<{ ok: true; id: string }> {
  const v = [
    input.code.trim(),
    input.name.trim(),
    input.inventoryType,
    input.uomCode.trim(),
    input.commodityCode.trim() || '0',
    input.productGroup?.trim() || null,
    input.accountId,
  ];
  const r = id
    ? await c.query<{ id: string }>(
        `UPDATE app.stock_item SET code = $2, name = $3, inventory_type = $4, uom_code = $5, commodity_code = $6,
                product_group = $7, account_id = $8, is_active = $9 WHERE id = $1 RETURNING id`,
        [id, ...v, input.isActive ?? true],
      )
    : await c.query<{ id: string }>(
        `INSERT INTO app.stock_item (office_id, company_id, code, name, inventory_type, uom_code, commodity_code,
                                     product_group, account_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id`,
        [tenant.officeId, tenant.companyId, ...v],
      );
  const row = r.rows[0];
  if (!row) throw new Refused('Артикулът не е намерен.');
  return { ok: true, id: row.id };
}

// ---------------------------------------------------------------------------
// Movements
// ---------------------------------------------------------------------------

export type StockMovementInput = {
  date: string;
  /** NRA movement type code, or 'opening'. */
  type: string;
  warehouseId: string;
  toWarehouseId: string | null;
  counterpartyId: string | null;
  documentType: string | null;
  documentNumber: string | null;
  documentDate: string | null;
  description: string;
  /** With it the movement posts its entry; without it, it only records the stock. */
  contraAccountId: string | null;
  lines: { itemId: string; quantity: string; value: string | null }[];
};

export function stockDirectionOf(type: string): StockDirection | null {
  return type === 'opening' ? 'opening' : (stockMovementType(type)?.direction ?? null);
}

const QTY = /^\d{1,16}(\.\d{1,6})?$/;
const MONEY = /^\d{1,17}(\.\d{1,2})?$/;

/** The checks that need no database. */
export function stockMovementProblems(input: StockMovementInput): string[] {
  const p: string[] = [];
  const dir = stockDirectionOf(input.type);
  if (!dir) p.push('Изберете вид на движението.');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.date)) p.push('Въведете дата.');
  if (dir === 'transfer' && (!input.toWarehouseId || input.toWarehouseId === input.warehouseId)) {
    p.push('Изберете друг склад, към който се прехвърля.');
  }
  if ((dir === 'opening' || dir === 'transfer') && input.contraAccountId) {
    p.push('Началната наличност и трансферът не се осчетоводяват.');
  }
  if (input.lines.length === 0) p.push('Добавете поне един ред.');
  input.lines.forEach((l, i) => {
    const n = i + 1;
    if (!l.itemId) p.push(`Ред ${n}: изберете артикул.`);
    if (!QTY.test(l.quantity) || new Decimal(l.quantity).lte(0)) {
      p.push(`Ред ${n}: количеството е положително число с до 6 знака след запетаята.`);
    }
    if (dir === 'opening' || dir === 'in') {
      if (l.value === null || !MONEY.test(l.value)) {
        p.push(`Ред ${n}: въведете стойност с до 2 знака след запетаята.`);
      }
    }
  });
  return p;
}

type LoadedLine = StockLine & { movementId: string };

/** Non-annulled lines of the given items, every warehouse, in valuation form. */
async function loadLines(c: PoolClient, itemIds: string[] | null): Promise<LoadedLine[]> {
  const r = await c.query<{
    movement_id: string;
    line_no: number;
    date: string;
    number: number;
    movement_type: string;
    item_id: string;
    warehouse_id: string;
    to_warehouse_id: string | null;
    quantity: string;
    value: string;
  }>(
    `SELECT m.id AS movement_id, l.line_no, to_char(m.movement_date, 'YYYY-MM-DD') AS date, m.number,
            m.movement_type, l.item_id, m.warehouse_id, m.to_warehouse_id, l.quantity::text, l.value::text
     FROM app.stock_movement m JOIN app.stock_movement_line l ON l.movement_id = m.id
     WHERE m.status = 'posted' AND ($1::uuid[] IS NULL OR l.item_id = ANY ($1))`,
    [itemIds],
  );
  return r.rows.map((x) => ({
    ref: `${x.movement_id}:${x.line_no}`,
    movementId: x.movement_id,
    date: x.date,
    // Movement numbers restart every year; dates order the years.
    seq: x.number,
    lineNo: x.line_no,
    direction: stockDirectionOf(x.movement_type) ?? 'in',
    itemId: x.item_id,
    warehouseId: x.warehouse_id,
    toWarehouseId: x.to_warehouse_id,
    quantity: x.quantity,
    value: x.value,
  }));
}

export type StockPostResult = { ok: true; movementId: string; number: number } | StockRefusal;

export async function postStockMovement(
  pool: Pool,
  tenant: ReportTenant,
  input: StockMovementInput,
): Promise<StockPostResult> {
  const problems = stockMovementProblems(input);
  if (problems.length) return { ok: false, problems };
  return guarded(() => withTenant(pool, tenant, (c) => postMovementIn(c, tenant, input)));
}

/**
 * Posts a movement inside the caller's transaction (also used by the import). Throws
 * Refused with the reason; the caller rolls back.
 */
async function postMovementIn(
  c: PoolClient,
  tenant: ReportTenant,
  input: StockMovementInput,
): Promise<{ ok: true; movementId: string; number: number }> {
  const setting = (
    await c.query<{ method: StockMethod }>('SELECT method FROM app.stock_setting FOR UPDATE')
  ).rows[0];
  if (!setting) throw new Refused('Първо изберете метод за оценка на запасите.');
  const dir = stockDirectionOf(input.type) as StockDirection;

  const wh = await c.query<{ id: string; is_active: boolean }>(
    'SELECT id, is_active FROM app.warehouse WHERE id = ANY ($1)',
    [[input.warehouseId, input.toWarehouseId].filter(Boolean)],
  );
  const expected = input.toWarehouseId ? 2 : 1;
  if (wh.rows.length !== expected) throw new Refused('Изберете склад.');
  if (wh.rows.some((w) => !w.is_active)) throw new Refused('Складът е неактивен.');

  const itemIds = [...new Set(input.lines.map((l) => l.itemId))];
  const items = new Map(
    (
      await c.query<{ id: string; account_id: string; is_active: boolean; code: string }>(
        'SELECT id, account_id, is_active, code FROM app.stock_item WHERE id = ANY ($1)',
        [itemIds],
      )
    ).rows.map((i) => [i.id, i]),
  );
  input.lines.forEach((l, i) => {
    const item = items.get(l.itemId);
    if (!item) throw new Refused(`Ред ${i + 1}: изберете артикул.`);
    if (!item.is_active) throw new Refused(`Ред ${i + 1}: артикулът ${item.code} е неактивен.`);
    if (item.account_id === input.contraAccountId) {
      throw new Refused(
        `Ред ${i + 1}: кореспондиращата сметка е сметката на артикула ${item.code}.`,
      );
    }
  });

  const period = (
    await c.query<{ id: string }>(
      'SELECT id FROM app.period WHERE $1::date BETWEEN start_date AND end_date',
      [input.date],
    )
  ).rows[0];
  if (!period) throw new Refused('За тази дата фирмата няма период.');

  const year = Number(input.date.slice(0, 4));
  const number =
    (
      await c.query<{ n: number }>(
        'SELECT coalesce(max(number), 0) + 1 AS n FROM app.stock_movement WHERE year = $1',
        [year],
      )
    ).rows[0]?.n ?? 1;

  // Value the new lines after every earlier movement of their items.
  const existing = await loadLines(c, itemIds);
  const fresh: StockLine[] = input.lines.map((l, i) => ({
    ref: `new:${i + 1}`,
    date: input.date,
    seq: dir === 'opening' ? 0 : number,
    lineNo: i + 1,
    direction: dir,
    itemId: l.itemId,
    warehouseId: input.warehouseId,
    toWarehouseId: input.toWarehouseId,
    quantity: l.quantity,
    value: dir === 'opening' || dir === 'in' ? l.value : null,
  }));
  const valued = valueStock(setting.method, [...existing, ...fresh]);
  if (valued.problem) {
    const n = valued.problem.ref.startsWith('new:') ? valued.problem.ref.slice(4) : null;
    throw new Refused(n ? `Ред ${n}: ${valued.problem.message}` : valued.problem.message);
  }
  const valueOf = new Map(valued.lines.map((v) => [v.ref, v.value]));
  const values = fresh.map((l) => valueOf.get(l.ref) ?? '0.00');

  let entryId: string | null = null;
  if (input.contraAccountId) {
    entryId = await postEntry(c, tenant, {
      periodId: period.id,
      date: input.date,
      description: `Складово движение № ${number}: ${typeLabel(input.type)}${input.description.trim() ? `, ${input.description.trim()}` : ''}`,
      inward: dir === 'in',
      contraAccountId: input.contraAccountId,
      byAccount: input.lines.reduce((m, l, i) => {
        const acc = items.get(l.itemId)?.account_id ?? '';
        m.set(acc, (m.get(acc) ?? new Decimal(0)).plus(values[i] ?? '0'));
        return m;
      }, new Map<string, Decimal>()),
      counterpartyId: input.counterpartyId,
      documentNumber: input.documentNumber?.trim() || null,
      documentDate: input.documentDate,
    });
  }

  const m = await c.query<{ id: string }>(
    `INSERT INTO app.stock_movement (office_id, company_id, year, number, movement_date, movement_type, warehouse_id,
                                         to_warehouse_id, counterparty_id, document_type, document_number, document_date,
                                         description, contra_account_id, entry_id, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16) RETURNING id`,
    [
      tenant.officeId,
      tenant.companyId,
      year,
      number,
      input.date,
      input.type,
      input.warehouseId,
      input.toWarehouseId,
      input.counterpartyId,
      input.documentType?.trim() || null,
      input.documentNumber?.trim() || null,
      input.documentDate,
      input.description.trim(),
      input.contraAccountId,
      entryId,
      tenant.userId,
    ],
  );
  const movementId = m.rows[0]?.id;
  if (!movementId) throw new Error('stock_movement insert returned no id');
  for (const [i, l] of input.lines.entries()) {
    await c.query(
      `INSERT INTO app.stock_movement_line (office_id, company_id, movement_id, line_no, item_id, quantity, value)
           VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [tenant.officeId, tenant.companyId, movementId, i + 1, l.itemId, l.quantity, values[i]],
    );
  }
  return { ok: true as const, movementId, number };
}

const typeLabel = (type: string) =>
  type === 'opening' ? 'Начална наличност' : (stockMovementType(type)?.label ?? type);

/** Receipt: Дт inventory accounts / Кт contra. Issue: Дт contra / Кт inventory accounts. */
async function postEntry(
  c: PoolClient,
  tenant: ReportTenant,
  e: {
    periodId: string;
    date: string;
    description: string;
    inward: boolean;
    contraAccountId: string;
    byAccount: Map<string, Decimal>;
    counterpartyId: string | null;
    documentNumber: string | null;
    documentDate: string | null;
  },
): Promise<string> {
  const total = [...e.byAccount.values()].reduce((s, v) => s.plus(v), new Decimal(0));
  if (total.isZero()) {
    throw new Refused(
      'Стойността на движението е нула: няма какво да се осчетоводи. Махнете кореспондиращата сметка.',
    );
  }
  const r = await c.query<{ id: string }>(
    `INSERT INTO app.journal_entry (office_id, company_id, period_id, entry_date, description, created_by)
     VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
    [
      tenant.officeId,
      tenant.companyId,
      e.periodId,
      e.date,
      e.description.slice(0, 500),
      tenant.userId,
    ],
  );
  const entryId = r.rows[0]?.id;
  if (!entryId) throw new Error('journal_entry insert returned no id');
  const lines: { account: string; side: 'D' | 'C'; amount: string; contra: boolean }[] = [];
  for (const [account, v] of e.byAccount) {
    if (v.isZero()) continue;
    lines.push({ account, side: e.inward ? 'D' : 'C', amount: v.toFixed(2), contra: false });
  }
  lines.push({
    account: e.contraAccountId,
    side: e.inward ? 'C' : 'D',
    amount: total.toFixed(2),
    contra: true,
  });
  for (const [i, l] of lines.entries()) {
    await c.query(
      `INSERT INTO app.journal_line (office_id, company_id, entry_id, line_no, account_id, side, amount, description,
                                     counterparty_id, document_number, document_date)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
      [
        tenant.officeId,
        tenant.companyId,
        entryId,
        i + 1,
        l.account,
        l.side,
        l.amount,
        e.description.slice(0, 500),
        l.contra ? e.counterpartyId : null,
        l.contra ? e.documentNumber : null,
        l.contra ? e.documentDate : null,
      ],
    );
  }
  await c.query(`UPDATE app.journal_entry SET status = 'posted' WHERE id = $1`, [entryId]);
  return entryId;
}

/** ЗСч чл. 8: a wrong movement is annulled (its entry reversed on its date). */
export async function annulStockMovement(
  pool: Pool,
  tenant: ReportTenant,
  movementId: string,
): Promise<{ ok: true } | StockRefusal> {
  return guarded(() =>
    withTenant(pool, tenant, async (c) => {
      await c.query('SELECT 1 FROM app.stock_setting FOR UPDATE');
      const m = (
        await c.query<{ entry_id: string | null; date: string; number: number; status: string }>(
          `SELECT entry_id, to_char(movement_date, 'YYYY-MM-DD') AS date, number, status
           FROM app.stock_movement WHERE id = $1 FOR UPDATE`,
          [movementId],
        )
      ).rows[0];
      if (!m) throw new Refused('Движението не е намерено.');
      if (m.status !== 'posted') throw new Refused('Движението вече е анулирано.');
      let annulEntry: string | null = null;
      if (m.entry_id) {
        annulEntry =
          (
            await c.query<{ id: string }>('SELECT app.reverse_entry($1, $2, $3) AS id', [
              m.entry_id,
              m.date,
              `Анулиране на складово движение № ${m.number}`,
            ])
          ).rows[0]?.id ?? null;
      }
      await c.query(
        `UPDATE app.stock_movement SET status = 'annulled', annul_entry_id = $2, annulled_at = now() WHERE id = $1`,
        [movementId, annulEntry],
      );
      return { ok: true as const };
    }),
  );
}

export type StockMovementRow = {
  id: string;
  number: number;
  date: string;
  movement_type: string;
  warehouse: string;
  to_warehouse: string | null;
  counterparty: string | null;
  document: string | null;
  document_date: string | null;
  description: string;
  status: 'posted' | 'annulled';
  entry_number: number | null;
  annul_entry_number: number | null;
  contra_account: string | null;
  lines: number;
  value: string;
};

const MOVEMENT_SELECT = `SELECT m.id, m.number, to_char(m.movement_date, 'YYYY-MM-DD') AS date, m.movement_type,
         w.code AS warehouse, tw.code AS to_warehouse, cp.name AS counterparty,
         nullif(concat_ws(' ', m.document_type, m.document_number), '') AS document,
         to_char(m.document_date, 'YYYY-MM-DD') AS document_date,
         m.description, m.status, e.number AS entry_number, ae.number AS annul_entry_number,
         ca.code AS contra_account,
         (SELECT count(*)::int FROM app.stock_movement_line l WHERE l.movement_id = m.id) AS lines,
         (SELECT coalesce(sum(l.value), 0)::text FROM app.stock_movement_line l WHERE l.movement_id = m.id) AS value
  FROM app.stock_movement m
  JOIN app.warehouse w ON w.id = m.warehouse_id
  LEFT JOIN app.warehouse tw ON tw.id = m.to_warehouse_id
  LEFT JOIN app.counterparty cp ON cp.id = m.counterparty_id
  LEFT JOIN app.journal_entry e ON e.id = m.entry_id
  LEFT JOIN app.journal_entry ae ON ae.id = m.annul_entry_id
  LEFT JOIN app.account ca ON ca.id = m.contra_account_id`;

export async function stockMovements(
  c: PoolClient,
  from: string,
  to: string,
): Promise<StockMovementRow[]> {
  return (
    await c.query<StockMovementRow>(
      `${MOVEMENT_SELECT} WHERE m.movement_date BETWEEN $1 AND $2 ORDER BY m.movement_date, m.number`,
      [from, to],
    )
  ).rows;
}

export async function stockMovement(c: PoolClient, id: string): Promise<StockMovementRow | null> {
  return (
    (await c.query<StockMovementRow>(`${MOVEMENT_SELECT} WHERE m.id = $1`, [id])).rows[0] ?? null
  );
}

export type StockMovementLineRow = {
  line_no: number;
  item_code: string;
  item_name: string;
  uom_code: string;
  quantity: string;
  value: string;
};

export async function stockMovementLines(
  c: PoolClient,
  movementId: string,
): Promise<StockMovementLineRow[]> {
  return (
    await c.query<StockMovementLineRow>(
      `SELECT l.line_no, i.code AS item_code, i.name AS item_name, i.uom_code, l.quantity::text, l.value::text
       FROM app.stock_movement_line l JOIN app.stock_item i ON i.id = l.item_id
       WHERE l.movement_id = $1 ORDER BY l.line_no`,
      [movementId],
    )
  ).rows;
}

// ---------------------------------------------------------------------------
// Summary and reconciliation
// ---------------------------------------------------------------------------

export type StockSummaryRow = StockMonthRow & {
  item_code: string;
  item_name: string;
  uom_code: string;
  warehouse_code: string;
  account_id: string;
};

/** Opening, receipts, issues and closing per item and warehouse for the days from..to. */
export async function stockSummaryFor(
  c: PoolClient,
  from: string,
  to: string,
): Promise<StockSummaryRow[]> {
  const lines = await loadLines(c, null);
  const valued = lines.map((l) => ({ ref: l.ref, value: l.value ?? '0' }));
  const rows = stockSummary(lines, valued, from, to);
  const items = new Map((await stockItems(c)).map((i) => [i.id, i]));
  const whs = new Map((await warehouses(c)).map((w) => [w.id, w]));
  return rows
    .map((r) => {
      const item = items.get(r.itemId);
      return {
        ...r,
        item_code: item?.code ?? '',
        item_name: item?.name ?? '',
        uom_code: item?.uom_code ?? '',
        warehouse_code: whs.get(r.warehouseId)?.code ?? '',
        account_id: item?.account_id ?? '',
      };
    })
    .sort(
      (a, b) =>
        a.item_code.localeCompare(b.item_code, 'bg') ||
        a.warehouse_code.localeCompare(b.warehouse_code, 'bg'),
    );
}

export type StockReconciliationRow = {
  account_id: string;
  code: string;
  name: string;
  stock: string;
  ledger: string;
  difference: string;
};

/**
 * Per inventory account (the accounts of the items): the value of the stock on `date`
 * against the debit balance of the account in the ledger on that date (posted entries of
 * the fiscal year, opening lines included). A difference means a movement or an entry is
 * missing on one side.
 */
export async function stockReconciliation(
  c: PoolClient,
  date: string,
): Promise<StockReconciliationRow[]> {
  const r = await c.query<StockReconciliationRow>(
    `WITH accounts AS (SELECT DISTINCT account_id FROM app.stock_item),
     stock AS (
       SELECT i.account_id,
              sum(CASE WHEN m.movement_type IN ('opening', '10', '20', '40', '60', '110') THEN l.value
                       WHEN m.movement_type = '80' THEN 0 ELSE -l.value END) AS v
       FROM app.stock_movement m
       JOIN app.stock_movement_line l ON l.movement_id = m.id
       JOIN app.stock_item i ON i.id = l.item_id
       WHERE m.status = 'posted' AND m.movement_date <= $1
       GROUP BY i.account_id
     ),
     ledger AS (
       SELECT l.account_id, sum(CASE WHEN l.side = 'D' THEN l.amount ELSE -l.amount END) AS v
       FROM app.journal_line l
       JOIN app.journal_entry e ON e.id = l.entry_id AND e.status = 'posted'
       JOIN app.period p ON p.id = e.period_id
       WHERE p.fiscal_year_id = (SELECT fiscal_year_id FROM app.period WHERE $1::date BETWEEN start_date AND end_date)
         AND e.entry_date <= $1
         AND l.account_id IN (SELECT account_id FROM accounts)
       GROUP BY l.account_id
     )
     SELECT a.id AS account_id, a.code, a.name,
            coalesce(s.v, 0)::numeric(19, 2)::text AS stock,
            coalesce(g.v, 0)::numeric(19, 2)::text AS ledger,
            (coalesce(s.v, 0) - coalesce(g.v, 0))::numeric(19, 2)::text AS difference
     FROM accounts x
     JOIN app.account a ON a.id = x.account_id
     LEFT JOIN stock s ON s.account_id = x.account_id
     LEFT JOIN ledger g ON g.account_id = x.account_id
     ORDER BY a.code COLLATE "C"`,
    [date],
  );
  return r.rows;
}

// ---------------------------------------------------------------------------
// Import from Excel
// ---------------------------------------------------------------------------

export type StockImportSummary = {
  warehouses: { added: number; existing: number };
  items: { added: number; existing: number };
  opening: { movements: number; lines: number; value: string };
};
export type StockImportResult =
  | { ok: true; committed: boolean; summary: StockImportSummary }
  | { ok: false; issues: ImportIssue[]; summary: StockImportSummary };

class Rollback extends Error {}

/**
 * Applies the warehouse import (ADR-0056) in ONE transaction: new warehouses and items
 * (existing codes are kept as they are), then the opening stock as one 'opening' movement
 * per warehouse on `date`. The preview runs the same code and rolls back, so it reports
 * every check of the database. Nothing is written unless there is no issue at all.
 */
export async function applyStockImport(
  pool: Pool,
  tenant: ReportTenant,
  parsed: ParsedStockImport,
  opts: { date: string; commit: boolean },
): Promise<StockImportResult> {
  const summary: StockImportSummary = {
    warehouses: { added: 0, existing: 0 },
    items: { added: 0, existing: 0 },
    opening: { movements: 0, lines: 0, value: '0.00' },
  };
  const issues: ImportIssue[] = [];
  const W = STOCK_IMPORT.warehouses.sheet;
  const I = STOCK_IMPORT.items.sheet;
  const O = STOCK_IMPORT.opening.sheet;
  const attempt = async (c: PoolClient, sheet: string, row: number, run: () => Promise<void>) => {
    await c.query('SAVEPOINT row');
    try {
      await run();
      await c.query('RELEASE SAVEPOINT row');
      return true;
    } catch (err) {
      await c.query('ROLLBACK TO SAVEPOINT row');
      const message = err instanceof Refused ? err.message : dbProblem(err);
      if (message === null) throw err;
      issues.push({ sheet, row, message });
      return false;
    }
  };
  try {
    await withTenant(pool, tenant, async (c) => {
      for (const w of parsed.warehouses) {
        const has = await c.query('SELECT 1 FROM app.warehouse WHERE code = $1', [w.code]);
        if (has.rowCount) {
          summary.warehouses.existing++;
          continue;
        }
        if (
          await attempt(c, W, w.row, async () => {
            await c.query(
              'INSERT INTO app.warehouse (office_id, company_id, code, name) VALUES ($1, $2, $3, $4)',
              [tenant.officeId, tenant.companyId, w.code, w.name],
            );
          })
        )
          summary.warehouses.added++;
      }

      const types = (
        await c.query<{ code: string; name: string }>(
          `SELECT DISTINCT code, name FROM app.saft_nomenclature WHERE kind = 'inventory_type'`,
        )
      ).rows;
      for (const it of parsed.items) {
        const has = await c.query('SELECT 1 FROM app.stock_item WHERE code = $1', [it.code]);
        if (has.rowCount) {
          summary.items.existing++;
          continue;
        }
        const type = /^\d{2}$/.test(it.inventoryType)
          ? it.inventoryType
          : types.find((t) => t.name.toLowerCase() === it.inventoryType.toLowerCase())?.code;
        if (!type || !types.some((t) => t.code === type)) {
          issues.push({
            sheet: I,
            row: it.row,
            message: `Видът запас „${it.inventoryType}“ го няма в номенклатурата на НАП (${types.map((t) => `${t.code} ${t.name}`).join(', ')}).`,
          });
          continue;
        }
        const account = (
          await c.query<{ id: string }>('SELECT id FROM app.account WHERE code = $1', [it.account])
        ).rows[0];
        if (!account) {
          issues.push({
            sheet: I,
            row: it.row,
            message: `Сметка ${it.account} я няма в сметкоплана.`,
          });
          continue;
        }
        if (
          await attempt(c, I, it.row, async () => {
            await insertOrUpdateItem(c, tenant, null, {
              code: it.code,
              name: it.name,
              inventoryType: type,
              uomCode: it.uomCode,
              commodityCode: it.commodityCode,
              productGroup: it.productGroup,
              accountId: account.id,
            });
          })
        )
          summary.items.added++;
      }

      if (parsed.opening.length) {
        const byWarehouse = new Map<string, ImportedOpening[]>();
        for (const o of parsed.opening) {
          byWarehouse.set(o.warehouse, [...(byWarehouse.get(o.warehouse) ?? []), o]);
        }
        let total = new Decimal(0);
        for (const [code, rows] of byWarehouse) {
          const wh = (
            await c.query<{ id: string }>('SELECT id FROM app.warehouse WHERE code = $1', [code])
          ).rows[0];
          if (!wh) {
            for (const o of rows)
              issues.push({ sheet: O, row: o.row, message: `Склад „${code}“ го няма.` });
            continue;
          }
          const lines: StockMovementInput['lines'] = [];
          for (const o of rows) {
            const item = (
              await c.query<{ id: string }>('SELECT id FROM app.stock_item WHERE code = $1', [
                o.item,
              ])
            ).rows[0];
            if (!item)
              issues.push({ sheet: O, row: o.row, message: `Артикул „${o.item}“ го няма.` });
            else lines.push({ itemId: item.id, quantity: o.quantity, value: o.value });
          }
          if (lines.length !== rows.length) continue;
          const input: StockMovementInput = {
            date: opts.date,
            type: 'opening',
            warehouseId: wh.id,
            toWarehouseId: null,
            counterpartyId: null,
            documentType: null,
            documentNumber: null,
            documentDate: null,
            description: 'Начална наличност (внос от Excel)',
            contraAccountId: null,
            lines,
          };
          await c.query('SAVEPOINT row');
          try {
            await postMovementIn(c, tenant, input);
            await c.query('RELEASE SAVEPOINT row');
            summary.opening.movements++;
            summary.opening.lines += lines.length;
            total = lines.reduce((s, l) => s.plus(l.value ?? '0'), total);
          } catch (err) {
            await c.query('ROLLBACK TO SAVEPOINT row');
            const message = err instanceof Refused ? err.message : dbProblem(err);
            if (message === null) throw err;
            const m = /^Ред (\d+): (.*)$/s.exec(message);
            const at = m ? rows[Number(m[1]) - 1] : undefined;
            issues.push({
              sheet: O,
              row: at?.row ?? rows[0]?.row ?? 0,
              message: m && at ? (m[2] ?? message) : message,
            });
          }
        }
        summary.opening.value = total.toFixed(2);
      }
      if (issues.length || !opts.commit) throw new Rollback();
    });
  } catch (err) {
    if (!(err instanceof Rollback)) throw err;
    return issues.length ? { ok: false, issues, summary } : { ok: true, committed: false, summary };
  }
  return { ok: true, committed: true, summary };
}
