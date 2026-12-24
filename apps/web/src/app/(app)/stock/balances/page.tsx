import Decimal from 'decimal.js';
import { formatAmount } from '@kantora/domain';
import { stockReconciliation, stockSummaryFor, withTenant } from '@kantora/db';
import { Badge, EmptyState } from '@/components/ui';
import { appPool } from '@/lib/db';
import { periodLabel } from '@/lib/period';
import { monthRange, qty, StockTabs, stockScope } from '../common';

/**
 * Наличности (ADR-0056): opening, receipts, issues and closing per item and warehouse for
 * the month, and the stock value per inventory account against the ledger at month end.
 */
export default async function StockBalancesPage() {
  const s = await stockScope();
  if ('screen' in s) return s.screen;
  if (!s.period) {
    return <EmptyState title="Изберете период" next="Смяна на период:" shortcut="Alt+P" />;
  }
  const { from, to } = monthRange(s.period);
  const { rows, rec } = await withTenant(appPool, s.tenant, async (c) => ({
    rows: await stockSummaryFor(c, from, to),
    rec: await stockReconciliation(c, to),
  }));
  const sum = (k: 'openingValue' | 'inValue' | 'outValue' | 'closingValue') =>
    rows.reduce((t, r) => t.plus(r[k]), new Decimal(0)).toFixed(2);
  const cur = s.period.ledgerCurrency;

  return (
    <section>
      <h1 className="mb-3 text-xl font-semibold">Склад — {periodLabel(s.period)}</h1>
      <StockTabs current="/stock/balances" />
      <h2 className="mb-2 font-semibold">Наличности по артикули и складове</h2>
      {rows.length === 0 ? (
        <EmptyState title="Няма наличности и движения до края на месеца" next="" />
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-sm" aria-label="Наличности">
            <thead>
              <tr className="text-left text-xs text-fg-muted">
                <th className="px-2 py-1 font-normal" rowSpan={2}>
                  Артикул
                </th>
                <th className="px-2 py-1 font-normal" rowSpan={2}>
                  Склад
                </th>
                <th className="px-2 py-1 font-normal" rowSpan={2}>
                  Мярка
                </th>
                {['Начална наличност', 'Постъпило', 'Изписано', 'Крайна наличност'].map((h) => (
                  <th
                    key={h}
                    className="border-l border-line px-2 py-1 text-center font-normal"
                    colSpan={2}
                  >
                    {h}
                  </th>
                ))}
              </tr>
              <tr className="border-b border-line-strong text-right text-xs text-fg-muted">
                {[0, 1, 2, 3].flatMap((i) => [
                  <th key={`q${i}`} className="border-l border-line px-2 py-1 font-normal">
                    к-во
                  </th>,
                  <th key={`v${i}`} className="px-2 py-1 font-normal">
                    стойност
                  </th>,
                ])}
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={`${r.itemId}|${r.warehouseId}`} className="border-b border-line">
                  <td className="px-2 py-1">
                    <span className="tabular-nums">{r.item_code}</span> {r.item_name}
                  </td>
                  <td className="px-2 py-1">{r.warehouse_code}</td>
                  <td className="px-2 py-1">{r.uom_code}</td>
                  {(
                    [
                      ['openingQty', 'openingValue'],
                      ['inQty', 'inValue'],
                      ['outQty', 'outValue'],
                      ['closingQty', 'closingValue'],
                    ] as const
                  ).flatMap(([q, v]) => [
                    <td key={q} className="border-l border-line px-2 py-1 text-right tabular-nums">
                      {qty(r[q])}
                    </td>,
                    <td key={v} className="px-2 py-1 text-right tabular-nums">
                      {formatAmount(r[v])}
                    </td>,
                  ])}
                </tr>
              ))}
              <tr className="font-semibold">
                <td className="px-2 py-1" colSpan={3}>
                  Общо, {cur}
                </td>
                {(['openingValue', 'inValue', 'outValue', 'closingValue'] as const).flatMap((k) => [
                  <td key={`${k}q`} className="border-l border-line" />,
                  <td key={k} className="px-2 py-1 text-right tabular-nums">
                    {formatAmount(sum(k))}
                  </td>,
                ])}
              </tr>
            </tbody>
          </table>
        </div>
      )}

      <h2 className="mt-6 mb-2 font-semibold">Равняване с главната книга към края на месеца</h2>
      {rec.length === 0 ? (
        <p className="text-sm text-fg-muted">Няма артикули.</p>
      ) : (
        <table
          className="w-full max-w-3xl border-collapse text-sm"
          aria-label="Равняване със сметките"
        >
          <thead>
            <tr className="border-b border-line-strong text-left text-xs text-fg-muted">
              <th className="px-2 py-1 font-normal">Сметка</th>
              <th className="px-2 py-1 text-right font-normal">Склад</th>
              <th className="px-2 py-1 text-right font-normal">Главна книга (Дт салдо)</th>
              <th className="px-2 py-1 text-right font-normal">Разлика</th>
              <th className="px-2 py-1 font-normal" />
            </tr>
          </thead>
          <tbody>
            {rec.map((r) => {
              const zero = new Decimal(r.difference).isZero();
              return (
                <tr key={r.account_id} className="border-b border-line">
                  <td className="px-2 py-1">
                    <span className="tabular-nums">{r.code}</span> {r.name}
                  </td>
                  <td className="px-2 py-1 text-right tabular-nums">{formatAmount(r.stock)}</td>
                  <td className="px-2 py-1 text-right tabular-nums">{formatAmount(r.ledger)}</td>
                  <td className={`px-2 py-1 text-right tabular-nums ${zero ? '' : 'text-warning'}`}>
                    {formatAmount(r.difference)}
                  </td>
                  <td className="px-2 py-1">
                    {zero ? (
                      <Badge kind="posted">равни</Badge>
                    ) : (
                      <Badge kind="warning">разлика</Badge>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
      <p className="mt-2 max-w-3xl text-xs text-fg-muted">
        Разлика има, когато движение е въведено без статия, а покупката или изписването не е
        осчетоводено отделно, или когато по сметката има статия без движение в склада.
      </p>
    </section>
  );
}
