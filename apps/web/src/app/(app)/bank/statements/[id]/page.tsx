import { can, formatAmount, formatDate } from '@kantora/domain';
import { statementReconciliation } from '@kantora/db';
import Link from '@/components/Link';
import { ListView } from '@/components/list/ListView';
import { notFound } from 'next/navigation';
import { z } from 'zod';
import { Badge, EmptyState } from '@/components/ui';
import { getAppContext } from '@/lib/context';
import { appPool } from '@/lib/db';
import { loadBankLines, type ListParams } from '@/lib/lists/load';
import { lineState } from '@/lib/lists/defs';
import { ClosingForm } from './ClosingForm';
import { RemoveStatement } from './RemoveStatement';
import { allowed } from '@/lib/allowed';

/**
 * The lines of one imported statement (ADR-0026); removable while none is posted. Each line
 * opens its разнасяне (ADR-0027). The reconciliation compares the books with the bank's
 * closing balance (ADR-0028).
 */
export default async function StatementPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<ListParams>;
}) {
  const { id } = await params;
  if (!z.uuid().safeParse(id).success) notFound();
  const ctx = await getAppContext();
  const role = ctx.office?.role;
  if (!ctx.office || !ctx.company) {
    return <EmptyState title="Изберете фирма" next="Смяна на фирма:" shortcut="Ctrl+Shift+K" />;
  }
  if (!allowed(role, 'accounting.view')) {
    return (
      <EmptyState
        title="Нямате достъп до счетоводството"
        next="Обърнете се към собственика на кантората."
      />
    );
  }
  const tenant = { userId: ctx.user.id, officeId: ctx.office.id, companyId: ctx.company.id };
  const sp = await searchParams;
  const [list, rec] = await Promise.all([
    loadBankLines(tenant, ctx.company.name, id),
    statementReconciliation(appPool, tenant, id),
  ]);
  if (!list || !rec) notFound();
  const lines = list.rows;
  const r = rec.result;
  const money = (v: string) => formatAmount(v);
  const posted = lines.filter((l) => l.status === 'posted').length;
  const firstOpen = lines.find((l) => l.status === 'open');
  return (
    <div className="max-w-6xl">
      <p className="mb-2 text-sm">
        <Link className="text-accent underline" href="/bank">
          ← Банка
        </Link>
      </p>
      <div className="mb-3 flex flex-wrap items-center gap-3">
        <h1 className="text-xl font-semibold">Банково извлечение</h1>
        <span className="text-sm text-fg-muted">
          {lines.length} {lines.length === 1 ? 'ред' : 'реда'} · осчетоводени {posted}
        </span>
        {firstOpen && can(role, 'accounting.post') ? (
          <Link
            className="rounded bg-accent px-3 py-1.5 text-sm font-medium text-accent-fg"
            href={`/bank/transactions/${firstOpen.id}`}
          >
            Разнасяне
          </Link>
        ) : null}
        {posted === 0 && can(role, 'accounting.post') ? (
          <span className="ml-auto">
            <RemoveStatement id={id} />
          </span>
        ) : null}
      </div>
      <ListView
        list={list}
        params={sp}
        label="Редове на извлечението"
        what="реда"
        exportParams={{ id }}
        cells={{
          state: (l) => (
            <Link className="text-accent underline" href={`/bank/transactions/${l.id}`}>
              {lineState(l)}
            </Link>
          ),
        }}
        empty={null}
      />

      <section aria-labelledby="rec-h" className="mt-6 rounded border border-line p-3">
        <div className="mb-2 flex flex-wrap items-center gap-3">
          <h2 id="rec-h" className="font-semibold">
            Равняване със салдото на банката
          </h2>
          {r ? (
            <Badge kind={r.ok ? 'posted' : 'warning'}>{r.ok ? 'Равнява се' : 'Има разлика'}</Badge>
          ) : null}
        </div>
        {rec.format === 'camt053' ? (
          <p className="text-sm">
            Салдата са от файла на банката (CAMT.053):{' '}
            {rec.opening
              ? `начално ${formatAmount(rec.opening.balance)} към ${formatDate(rec.opening.date)}, `
              : ''}
            {rec.closingDate && rec.closingBalance
              ? `крайно ${formatAmount(rec.closingBalance)} към ${formatDate(rec.closingDate)}.`
              : 'файлът няма крайно салдо.'}
          </p>
        ) : can(role, 'accounting.post') ? (
          <ClosingForm
            statementId={id}
            date={rec.closingDate ?? rec.lastLineDate ?? ''}
            balance={rec.closingBalance ? formatAmount(rec.closingBalance) : ''}
          />
        ) : null}
        {rec.sharedWith.length ? (
          <p className="mt-2 text-sm text-warning">
            Сметка {rec.accountLabel} се ползва и за: {rec.sharedWith.join(', ')}. Салдото и
            неразнесените редове включват и тях.
          </p>
        ) : null}
        {rec.blocker ? (
          <p role="alert" className="mt-2 text-sm text-warning">
            {rec.blocker}
          </p>
        ) : r && rec.closingDate ? (
          <table className="mt-3 text-sm" aria-label="Равняване">
            <tbody>
              <tr>
                <th scope="row" className="pr-6 text-left font-normal text-fg-muted">
                  Салдо по {rec.accountLabel} към {formatDate(rec.closingDate)}
                </th>
                <td className="text-right tabular-nums">{money(r.ledger)}</td>
              </tr>
              <tr>
                <th scope="row" className="pr-6 text-left font-normal text-fg-muted">
                  + неразнесени редове до тази дата
                </th>
                <td className="text-right tabular-nums">{money(r.unposted)}</td>
              </tr>
              <tr className="border-t border-line">
                <th scope="row" className="pr-6 text-left font-normal text-fg-muted">
                  = очаквано салдо
                </th>
                <td className="text-right tabular-nums">{money(r.expected)}</td>
              </tr>
              <tr>
                <th scope="row" className="pr-6 text-left font-normal text-fg-muted">
                  Крайно салдо по извлечението
                </th>
                <td className="text-right tabular-nums">{money(r.closing)}</td>
              </tr>
              <tr className="border-t border-line font-semibold">
                <th scope="row" className="pr-6 text-left">
                  Разлика
                </th>
                <td className="text-right tabular-nums">
                  {money(r.difference)} {rec.currency}
                </td>
              </tr>
            </tbody>
          </table>
        ) : (
          <p className="mt-2 text-sm text-fg-muted">
            Въведете крайното салдо от извлечението, за да се сравни с книгите.
          </p>
        )}
        {r && !r.ok ? (
          <p className="mt-2 text-sm text-fg-muted">
            Разликата идва от статия по банковата сметка извън извлеченията, от липсващо извлечение
            или от грешно въведено салдо.
          </p>
        ) : null}
      </section>
    </div>
  );
}
