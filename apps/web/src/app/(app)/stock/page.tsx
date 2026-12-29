import { can, formatAmount, formatDate } from '@kantora/domain';
import { stockMethod, stockMovements, withTenant } from '@kantora/db';
import Link from '@/components/Link';
import { Badge, EmptyState } from '@/components/ui';
import { appPool } from '@/lib/db';
import { periodLabel } from '@/lib/period';
import { monthRange, StockTabs, stockScope, typeLabel } from './common';

/** Склад (ADR-0056): the movements of the month. */
export default async function StockPage() {
  const s = await stockScope();
  if ('screen' in s) return s.screen;
  if (!s.period) {
    return <EmptyState title="Изберете период" next="Смяна на период:" shortcut="Alt+P" />;
  }
  const { from, to } = monthRange(s.period);
  const { method, rows } = await withTenant(appPool, s.tenant, async (c) => ({
    method: await stockMethod(c),
    rows: await stockMovements(c, from, to),
  }));
  const canPost = can(s.role, 'accounting.post');

  return (
    <section>
      <div className="mb-3 flex flex-wrap items-center gap-3">
        <h1 className="text-xl font-semibold">Склад — {periodLabel(s.period)}</h1>
        {canPost && method && !s.period.locked ? (
          <Link
            href="/stock/new"
            className="ml-auto rounded bg-accent px-3 py-1.5 font-medium text-accent-fg"
          >
            Ново движение
          </Link>
        ) : null}
      </div>
      <StockTabs current="/stock" />
      {!method ? (
        <EmptyState
          title="Складът още не е започнат"
          next="Изберете метод за оценка, складове и артикули в „Артикули и складове“."
        />
      ) : rows.length === 0 ? (
        <EmptyState
          title="Няма складови движения за месеца"
          next={canPost ? 'Ново движение: бутонът горе вдясно.' : ''}
        />
      ) : (
        <table className="w-full border-collapse text-sm" aria-label="Складови движения">
          <thead>
            <tr className="border-b border-line-strong text-left text-xs text-fg-muted">
              <th className="px-2 py-1 font-normal">№</th>
              <th className="px-2 py-1 font-normal">Дата</th>
              <th className="px-2 py-1 font-normal">Вид</th>
              <th className="px-2 py-1 font-normal">Склад</th>
              <th className="px-2 py-1 font-normal">Контрагент</th>
              <th className="px-2 py-1 font-normal">Документ</th>
              <th className="px-2 py-1 text-right font-normal">Редове</th>
              <th className="px-2 py-1 text-right font-normal">Стойност</th>
              <th className="px-2 py-1 font-normal">Статия</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((m) => (
              <tr
                key={m.id}
                className={`border-b border-line ${m.status === 'annulled' ? 'text-fg-muted' : ''}`}
              >
                <td className="px-2 py-1 tabular-nums">
                  <Link href={`/stock/movements/${m.id}`} className="text-accent underline">
                    {m.number}
                  </Link>
                  {m.status === 'annulled' ? (
                    <span className="ml-1">
                      <Badge kind="reversed">анулирано</Badge>
                    </span>
                  ) : null}
                </td>
                <td className="px-2 py-1 tabular-nums">{formatDate(m.date)}</td>
                <td className="px-2 py-1">
                  <span className="text-fg-muted tabular-nums">
                    {m.movement_type === 'opening' ? '' : `${m.movement_type} `}
                  </span>
                  {typeLabel(m.movement_type)}
                </td>
                <td className="px-2 py-1">
                  {m.warehouse}
                  {m.to_warehouse ? ` → ${m.to_warehouse}` : ''}
                </td>
                <td className="px-2 py-1">{m.counterparty ?? ''}</td>
                <td className="px-2 py-1">{m.document ?? ''}</td>
                <td className="px-2 py-1 text-right tabular-nums">{m.lines}</td>
                <td className="px-2 py-1 text-right tabular-nums">{formatAmount(m.value)}</td>
                <td className="px-2 py-1 tabular-nums">{m.entry_number ?? '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <p className="mt-3 text-xs text-fg-muted">
        Стойностите в {s.period.ledgerCurrency}. „—“ в колона „Статия“: движението само отразява
        наличността (например покупка, осчетоводена от дневника за покупки).
      </p>
    </section>
  );
}
