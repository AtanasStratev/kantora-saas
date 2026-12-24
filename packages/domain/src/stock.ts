/**
 * Minimal warehouse (phase 8 step 4, ADR-0056): the value of every issue and the stock of
 * every item in every warehouse, recomputed from the movements. Pure.
 *
 * Methods of СС 2, т. 9.2 (docs/legal/accounting/SS02-kik-info-2026-12-25.txt):
 * - 'fifo': „първа входяща - първа изходяща“: the oldest receipts are issued first;
 * - 'weighted_average': „средно претеглена стойност“, computed „след всяко постъпление“
 *   (moving average). The periodic variant of the same point is not offered.
 * Specific identification (т. 9.1) and LIFO (т. 10) are not offered.
 *
 * An issue of part of the stock takes value × issued / available (FIFO: per receipt layer),
 * rounded to cents by rounding.ts; an issue of all of it takes the whole remaining value,
 * so no cent is left behind on an empty stock.
 */
import Decimal from 'decimal.js';
import { roundHalfUp } from './rounding';

const D = Decimal.clone({ precision: 40 });

export const STOCK_METHODS = ['weighted_average', 'fifo'] as const;
export type StockMethod = (typeof STOCK_METHODS)[number];
export const STOCK_METHOD_LABEL: Record<StockMethod, string> = {
  weighted_average: 'Средно претеглена стойност (след всяко постъпление)',
  fifo: 'FIFO (първа входяща, първа изходяща)',
};

/**
 * What a movement does to the stock. 'opening': the stock taken over when the warehouse is
 * started (not a SAF-T movement). 'transfer': out of `warehouseId` into `toWarehouseId`.
 */
export type StockDirection = 'opening' | 'in' | 'out' | 'transfer';

/**
 * The NRA movement types (nomenclature "Stock movement", SAF-T V_1.0.3) the program
 * offers, with their direction. Value-only types (90, 100, 101, 130, 140) and 180 are not
 * offered in the minimal warehouse.
 */
export const STOCK_MOVEMENT_TYPES = [
  { code: '10', direction: 'in', label: 'Покупка' },
  { code: '20', direction: 'in', label: 'Материални запаси от производство (продукция)' },
  { code: '40', direction: 'in', label: 'Връщане на продадени продукти' },
  { code: '60', direction: 'in', label: 'Получени отстъпки в натура' },
  { code: '110', direction: 'in', label: 'Положителна корекция от инвентаризацията' },
  { code: '30', direction: 'out', label: 'Продажба' },
  { code: '50', direction: 'out', label: 'Връщане на закупени продукти' },
  { code: '65', direction: 'out', label: 'Предоставени отстъпки в натура' },
  { code: '70', direction: 'out', label: 'Материални запаси за производство' },
  { code: '120', direction: 'out', label: 'Отрицателна корекция от инвентаризацията' },
  { code: '150', direction: 'out', label: 'Безвъзмездно предоставени материални запаси' },
  { code: '160', direction: 'out', label: 'Брак на материални запаси' },
  { code: '170', direction: 'out', label: 'Материални запаси с изтекъл срок на годност' },
  { code: '80', direction: 'transfer', label: 'Вътрешен трансфер' },
] as const satisfies readonly { code: string; direction: StockDirection; label: string }[];

export type StockMovementTypeCode = (typeof STOCK_MOVEMENT_TYPES)[number]['code'];

export function stockMovementType(code: string) {
  return STOCK_MOVEMENT_TYPES.find((t) => t.code === code) ?? null;
}

export type StockLine = {
  /** Stable reference of the line (movement id + line number). */
  ref: string;
  date: string;
  /** Order of movements on the same date (movement number), then line number. */
  seq: number;
  lineNo: number;
  direction: StockDirection;
  itemId: string;
  warehouseId: string;
  toWarehouseId?: string | null;
  quantity: string;
  /** Required for 'opening' and 'in'; ignored (computed) for 'out' and 'transfer'. */
  value?: string | null;
};

export type ValuedLine = { ref: string; value: string };
export type StockBalance = { itemId: string; warehouseId: string; quantity: string; value: string };
export type StockProblem = { ref: string; message: string };

type Layer = { qty: Decimal; value: Decimal };

const key = (itemId: string, warehouseId: string) => `${itemId}|${warehouseId}`;

export function sortStockLines<T extends Pick<StockLine, 'date' | 'seq' | 'lineNo' | 'direction'>>(
  lines: readonly T[],
): T[] {
  return [...lines].sort(
    (a, b) =>
      (a.date < b.date ? -1 : a.date > b.date ? 1 : 0) ||
      // The opening stock comes before every movement of its day.
      (a.direction === 'opening' ? 0 : 1) - (b.direction === 'opening' ? 0 : 1) ||
      a.seq - b.seq ||
      a.lineNo - b.lineNo,
  );
}

/**
 * Values every line in date order. Stops at the first issue larger than the stock (the
 * program never lets stock go negative) and reports it; lines after it are not valued.
 */
export function valueStock(
  method: StockMethod,
  lines: readonly StockLine[],
): { lines: ValuedLine[]; balances: StockBalance[]; problem: StockProblem | null } {
  const stock = new Map<string, Layer[]>();
  const out: ValuedLine[] = [];
  const layersOf = (k: string) => {
    let l = stock.get(k);
    if (!l) {
      l = [];
      stock.set(k, l);
    }
    return l;
  };

  const receive = (k: string, qty: Decimal, value: Decimal) => {
    const layers = layersOf(k);
    const pool = layers[0];
    if (method === 'weighted_average' && pool) {
      // One pool: the average moves with every receipt.
      layers[0] = { qty: pool.qty.plus(qty), value: pool.value.plus(value) };
    } else {
      layers.push({ qty, value });
    }
  };

  /** Takes qty out; returns the layers taken (FIFO: oldest first), or null if short. */
  const issue = (k: string, qty: Decimal): Layer[] | null => {
    const layers = layersOf(k);
    const available = layers.reduce((s, l) => s.plus(l.qty), new D(0));
    if (qty.gt(available)) return null;
    let left = qty;
    const taken: Layer[] = [];
    while (left.gt(0)) {
      const layer = layers[0];
      if (!layer) return null; // unreachable: qty <= available
      if (left.gte(layer.qty)) {
        taken.push(layer);
        left = left.minus(layer.qty);
        layers.shift();
      } else {
        const part = roundHalfUp(layer.value.times(left).div(layer.qty), 2);
        taken.push({ qty: left, value: part });
        layers[0] = { qty: layer.qty.minus(left), value: layer.value.minus(part) };
        left = new D(0);
      }
    }
    return taken;
  };

  for (const l of sortStockLines(lines)) {
    const qty = new D(l.quantity);
    const from = key(l.itemId, l.warehouseId);
    if (l.direction === 'opening' || l.direction === 'in') {
      const value = new D(l.value ?? '0');
      receive(from, qty, value);
      out.push({ ref: l.ref, value: value.toFixed(2) });
      continue;
    }
    const taken = issue(from, qty);
    if (taken === null) {
      const have = (stock.get(from) ?? []).reduce((s, x) => s.plus(x.qty), new D(0));
      return {
        lines: out,
        balances: balancesOf(stock),
        problem: {
          ref: l.ref,
          message: `Наличността към ${l.date} е ${formatQty(have)}, а се изписват ${formatQty(qty)}.`,
        },
      };
    }
    const value = taken.reduce((sum, t) => sum.plus(t.value), new D(0));
    out.push({ ref: l.ref, value: value.toFixed(2) });
    if (l.direction === 'transfer') {
      if (!l.toWarehouseId || l.toWarehouseId === l.warehouseId) {
        return {
          lines: out,
          balances: balancesOf(stock),
          problem: { ref: l.ref, message: 'Трансферът е към друг склад.' },
        };
      }
      // FIFO keeps the receipt layers apart in the target warehouse too.
      for (const t of taken) receive(key(l.itemId, l.toWarehouseId), t.qty, t.value);
    }
  }
  return { lines: out, balances: balancesOf(stock), problem: null };
}

function balancesOf(stock: Map<string, Layer[]>): StockBalance[] {
  return [...stock.entries()]
    .map(([k, layers]) => {
      const [itemId, warehouseId] = k.split('|') as [string, string];
      const quantity = layers.reduce((s, l) => s.plus(l.qty), new D(0));
      const value = layers.reduce((s, l) => s.plus(l.value), new D(0));
      return { itemId, warehouseId, quantity: quantity.toFixed(6), value: value.toFixed(2) };
    })
    .sort((a, b) => (a.itemId + a.warehouseId < b.itemId + b.warehouseId ? -1 : 1));
}

/** Quantity for people: decimal comma, no trailing zeros. */
export function formatQty(q: Decimal | string): string {
  return new D(q)
    .toFixed(6)
    .replace(/\.?0+$/, '')
    .replace('.', ',');
}

export type StockMonthRow = {
  itemId: string;
  warehouseId: string;
  openingQty: string;
  openingValue: string;
  inQty: string;
  inValue: string;
  outQty: string;
  outValue: string;
  closingQty: string;
  closingValue: string;
};

/**
 * Opening, receipts, issues and closing per item and warehouse for the days from..to,
 * from valued lines. A transfer is an issue of its source warehouse and a receipt of its
 * target. The opening stock dated inside the range counts as opening.
 */
export function stockSummary(
  lines: readonly StockLine[],
  valued: readonly ValuedLine[],
  from: string,
  to: string,
): StockMonthRow[] {
  const valueOf = new Map(valued.map((v) => [v.ref, new D(v.value)]));
  type Acc = { oq: Decimal; ov: Decimal; iq: Decimal; iv: Decimal; xq: Decimal; xv: Decimal };
  const acc = new Map<string, Acc>();
  const get = (k: string) => {
    let a = acc.get(k);
    if (!a) {
      const z = new D(0);
      a = { oq: z, ov: z, iq: z, iv: z, xq: z, xv: z };
      acc.set(k, a);
    }
    return a;
  };
  for (const l of lines) {
    const v = valueOf.get(l.ref);
    if (v === undefined || l.date > to) continue;
    const q = new D(l.quantity);
    const before = l.date < from || l.direction === 'opening';
    const add = (k: string, sign: 1 | -1) => {
      const a = get(k);
      if (before) {
        a.oq = a.oq.plus(q.times(sign));
        a.ov = a.ov.plus(v.times(sign));
      } else if (sign === 1) {
        a.iq = a.iq.plus(q);
        a.iv = a.iv.plus(v);
      } else {
        a.xq = a.xq.plus(q);
        a.xv = a.xv.plus(v);
      }
    };
    if (l.direction === 'opening' || l.direction === 'in') add(key(l.itemId, l.warehouseId), 1);
    else {
      add(key(l.itemId, l.warehouseId), -1);
      if (l.direction === 'transfer' && l.toWarehouseId) add(key(l.itemId, l.toWarehouseId), 1);
    }
  }
  return [...acc.entries()]
    .map(([k, a]) => {
      const [itemId, warehouseId] = k.split('|') as [string, string];
      return {
        itemId,
        warehouseId,
        openingQty: a.oq.toFixed(6),
        openingValue: a.ov.toFixed(2),
        inQty: a.iq.toFixed(6),
        inValue: a.iv.toFixed(2),
        outQty: a.xq.toFixed(6),
        outValue: a.xv.toFixed(2),
        closingQty: a.oq.plus(a.iq).minus(a.xq).toFixed(6),
        closingValue: a.ov.plus(a.iv).minus(a.xv).toFixed(2),
      };
    })
    .sort((a, b) => (a.itemId + a.warehouseId < b.itemId + b.warehouseId ? -1 : 1));
}
