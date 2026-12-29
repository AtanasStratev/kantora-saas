import Decimal from 'decimal.js';
import { can, formatAmount, formatDate } from '@kantora/domain';
import { stockMovement, stockMovementLines, withTenant } from '@kantora/db';
import Link from '@/components/Link';
import { notFound } from 'next/navigation';
import { z } from 'zod';
import { Badge } from '@/components/ui';
import { appPool } from '@/lib/db';
import { qty, stockScope, typeLabel } from '../../common';
import { AnnulMovementButton } from '../../forms';

/** One stock movement with its lines (ADR-0056). */
export default async function StockMovementPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ posted?: string }>;
}) {
  const s = await stockScope();
  if ('screen' in s) return s.screen;
  const { id } = await params;
  if (!z.uuid().safeParse(id).success) notFound();
  const data = await withTenant(appPool, s.tenant, async (c) => {
    const m = await stockMovement(c, id);
    return m ? { m, lines: await stockMovementLines(c, id) } : null;
  });
  if (!data) notFound();
  const { m, lines } = data;
  const posted = (await searchParams).posted === '1';
  const title = `Складово движение № ${m.number}`;
  const dl = (k: string, v: React.ReactNode) =>
    v ? (
      <div className="flex gap-2">
        <dt className="w-44 shrink-0 text-fg-muted">{k}</dt>
        <dd>{v}</dd>
      </div>
    ) : null;

  return (
    <div className="max-w-4xl">
      <p className="mb-2 text-sm">
        <Link className="text-accent underline" href="/stock">
          ← Склад
        </Link>
      </p>
      <h1 className="mb-1 flex flex-wrap items-center gap-2 text-xl font-semibold">
        {title}
        {m.status === 'annulled' ? (
          <Badge kind="reversed">анулирано</Badge>
        ) : (
          <Badge kind="posted">осчетоводено</Badge>
        )}
      </h1>
      {posted && m.status === 'posted' ? (
        <p role="status" className="mb-3 text-sm text-positive">
          Движението е осчетоводено.{' '}
          <Link className="text-accent underline" href="/stock/new">
            Ново движение
          </Link>
        </p>
      ) : null}
      <dl className="mb-4 grid gap-1 text-sm">
        {dl('Дата', formatDate(m.date))}
        {dl(
          'Вид',
          `${m.movement_type === 'opening' ? '' : `${m.movement_type} `}${typeLabel(m.movement_type)}`,
        )}
        {dl('Склад', `${m.warehouse}${m.to_warehouse ? ` → ${m.to_warehouse}` : ''}`)}
        {dl('Контрагент', m.counterparty)}
        {dl(
          'Документ',
          m.document
            ? `${m.document}${m.document_date ? ` от ${formatDate(m.document_date)}` : ''}`
            : null,
        )}
        {dl('Описание', m.description)}
        {dl('Кореспондираща сметка', m.contra_account)}
        {dl('Статия', m.entry_number ? `№ ${m.entry_number}` : 'няма (само наличност)')}
        {dl('Сторно', m.annul_entry_number ? `№ ${m.annul_entry_number}` : null)}
      </dl>
      <table className="mb-4 w-full border-collapse text-sm" aria-label="Редове">
        <thead>
          <tr className="border-b border-line-strong text-left text-xs text-fg-muted">
            <th className="px-2 py-1 font-normal">№</th>
            <th className="px-2 py-1 font-normal">Артикул</th>
            <th className="px-2 py-1 text-right font-normal">Количество</th>
            <th className="px-2 py-1 font-normal">Мярка</th>
            <th className="px-2 py-1 text-right font-normal">Стойност</th>
            <th className="px-2 py-1 text-right font-normal">Ед. цена</th>
          </tr>
        </thead>
        <tbody>
          {lines.map((l) => (
            <tr key={l.line_no} className="border-b border-line">
              <td className="px-2 py-1 tabular-nums">{l.line_no}</td>
              <td className="px-2 py-1">
                <span className="tabular-nums">{l.item_code}</span> {l.item_name}
              </td>
              <td className="px-2 py-1 text-right tabular-nums">{qty(l.quantity)}</td>
              <td className="px-2 py-1">{l.uom_code}</td>
              <td className="px-2 py-1 text-right tabular-nums">{formatAmount(l.value)}</td>
              <td className="px-2 py-1 text-right tabular-nums text-fg-muted">
                {formatAmount(new Decimal(l.value).div(l.quantity), 4)}
              </td>
            </tr>
          ))}
          <tr className="font-semibold">
            <td className="px-2 py-1" colSpan={4}>
              Общо
            </td>
            <td className="px-2 py-1 text-right tabular-nums">{formatAmount(m.value)}</td>
            <td />
          </tr>
        </tbody>
      </table>
      {m.status === 'posted' && can(s.role, 'accounting.post') ? (
        <AnnulMovementButton id={m.id} title={title} />
      ) : null}
    </div>
  );
}
