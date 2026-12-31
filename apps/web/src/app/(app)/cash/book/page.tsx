import { cashColumn, formatAmount, formatDate } from '@kantora/domain';
import { cashBookReport } from '@kantora/db';
import Link from '@/components/Link';
import { PrintButton } from '@/components/PrintButton';
import { EmptyState } from '@/components/ui';
import { pickDesk } from '@/lib/cash';
import { getAppContext } from '@/lib/context';
import { appPool } from '@/lib/db';
import { periodLabel } from '@/lib/period';
import { allowed } from '@/lib/allowed';

/**
 * Касова книга (ADR-0025): every posted line of the desk's cash account, day by day. It is
 * the account itself, so the closing balance equals the account's; entries without a cash
 * order are marked for checking.
 */
export default async function CashBookPage({
  searchParams,
}: {
  searchParams: Promise<{ desk?: string }>;
}) {
  const ctx = await getAppContext();
  const role = ctx.office?.role;
  if (!ctx.office || !ctx.company || !ctx.period) {
    return (
      <EmptyState title="Изберете фирма и период" next="Смяна на фирма:" shortcut="Ctrl+Shift+K" />
    );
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
  const { desk } = await pickDesk(tenant, (await searchParams).desk);
  if (!desk)
    return (
      <EmptyState title="Няма въведена каса" next="Касата се добавя от екрана „Каса“ (g n)." />
    );
  const book = await cashBookReport(appPool, tenant, desk.id, ctx.period.id);
  if (!book) return <EmptyState title="Няма данни" next="" />;
  const negative = book.lowest.startsWith('-');
  return (
    <div className="max-w-5xl">
      <p className="mb-2 flex items-center gap-3 text-sm print:hidden">
        <Link className="text-accent underline" href={`/cash?desk=${desk.id}`}>
          ← Каса
        </Link>
        <PrintButton />
      </p>
      <h1 className="mb-1 text-xl font-semibold">
        Касова книга „{desk.name}“ — {periodLabel(ctx.period)}
      </h1>
      <p className="mb-3 text-sm text-fg-muted">
        {ctx.company.name} · сметка {desk.accountLabel} · в {ctx.period.ledgerCurrency}. Книгата е
        сметката на касата: крайното салдо е салдото на сметката.
      </p>
      {book.withoutOrder > 0 ? (
        <p role="note" className="mb-3 rounded border border-line p-2 text-sm">
          {book.withoutOrder} {book.withoutOrder === 1 ? 'ред е' : 'реда са'} по сметката на касата
          без касов ордер. Проверете ги.
        </p>
      ) : null}
      {negative ? (
        <p role="alert" className="mb-3 rounded border border-negative p-2 text-sm text-negative">
          Наличността в касата е отрицателна поне един ден (най-ниско {formatAmount(book.lowest)}).
        </p>
      ) : null}
      <dl className="mb-4 grid max-w-md grid-cols-[1fr_auto] gap-x-4 gap-y-1 text-sm">
        <dt>Начално салдо</dt>
        <dd className="text-right tabular-nums" data-testid="book-opening">
          {formatAmount(book.opening)}
        </dd>
        <dt>Приход</dt>
        <dd className="text-right tabular-nums" data-testid="book-receipts">
          {formatAmount(book.receipts)}
        </dd>
        <dt>Разход</dt>
        <dd className="text-right tabular-nums" data-testid="book-payments">
          {formatAmount(book.payments)}
        </dd>
        <dt className="font-semibold">Крайно салдо</dt>
        <dd className="text-right font-semibold tabular-nums" data-testid="book-closing">
          {formatAmount(book.closing)}
        </dd>
      </dl>
      {book.days.length === 0 ? (
        <EmptyState title="Няма движения по касата за месеца" next="" />
      ) : (
        <table className="w-full border-collapse text-sm" aria-label="Касова книга">
          <thead>
            <tr className="border-b border-line-strong text-left text-xs text-fg-muted">
              <th className="px-2 py-1 font-normal">Дата</th>
              <th className="px-2 py-1 font-normal">Документ</th>
              <th className="px-2 py-1 font-normal">Лице / основание</th>
              <th className="px-2 py-1 text-right font-normal">Приход</th>
              <th className="px-2 py-1 text-right font-normal">Разход</th>
              <th className="px-2 py-1 text-right font-normal">Наличност</th>
            </tr>
          </thead>
          {book.days.map((d) => (
            <tbody key={d.date}>
              <tr className="text-xs text-fg-muted">
                <td className="px-2 pt-2 tabular-nums" colSpan={5}>
                  {formatDate(d.date)} · начална наличност
                </td>
                <td className="px-2 pt-2 text-right tabular-nums">{formatAmount(d.opening)}</td>
              </tr>
              {d.lines.map((l, i) => (
                <tr key={`${l.entryNumber}-${i}`} className="border-b border-line">
                  <td className="px-2 py-1 tabular-nums">{formatDate(l.date)}</td>
                  <td className="px-2 py-1">
                    {l.order
                      ? `${l.order.kind === 'receipt' ? 'ПКО' : 'РКО'} № ${l.order.number}${l.order.annulment ? ' (анулиране)' : ''}`
                      : `статия № ${l.entryNumber} (без ордер)`}
                  </td>
                  <td className="px-2 py-1">
                    {l.order ? `${l.order.person} · ${l.description}` : l.description}
                  </td>
                  <td className="px-2 py-1 text-right tabular-nums">
                    {cashColumn(l).column === 'receipts' ? formatAmount(cashColumn(l).amount) : ''}
                  </td>
                  <td className="px-2 py-1 text-right tabular-nums">
                    {cashColumn(l).column === 'payments' ? formatAmount(cashColumn(l).amount) : ''}
                  </td>
                  <td />
                </tr>
              ))}
              <tr className="font-semibold">
                <td className="px-2 py-1" colSpan={3}>
                  Общо за {formatDate(d.date)}
                </td>
                <td className="px-2 py-1 text-right tabular-nums">{formatAmount(d.receipts)}</td>
                <td className="px-2 py-1 text-right tabular-nums">{formatAmount(d.payments)}</td>
                <td className="px-2 py-1 text-right tabular-nums">{formatAmount(d.closing)}</td>
              </tr>
            </tbody>
          ))}
        </table>
      )}
    </div>
  );
}
