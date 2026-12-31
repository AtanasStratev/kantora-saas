import { can, CASH_ORDER_TITLE, formatAmount, formatDate } from '@kantora/domain';
import { cashOrders } from '@kantora/db';
import Link from '@/components/Link';
import { EmptyState } from '@/components/ui';
import { pickDesk } from '@/lib/cash';
import { getAppContext } from '@/lib/context';
import { appPool } from '@/lib/db';
import { loadAccounts } from '@/lib/ledger-data';
import { periodLabel } from '@/lib/period';
import { AnnulButton, NewCashDeskForm } from './forms';
import { allowed } from '@/lib/allowed';

/** Каса (ADR-0025): the orders of the month for a desk; the cash book; the desks. */
export default async function CashPage({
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
  const [{ desks, desk }, accounts] = await Promise.all([
    pickDesk(tenant, (await searchParams).desk),
    loadAccounts(tenant),
  ]);
  const orders = desk ? await cashOrders(appPool, tenant, desk.id, ctx.period.id) : [];
  const canPost = can(role, 'accounting.post');
  const canEdit = can(role, 'company.edit');
  const q = desk ? `?desk=${desk.id}` : '';

  return (
    <div className="grid gap-6 lg:grid-cols-[1fr_20rem]">
      <section>
        <div className="mb-4 flex flex-wrap items-center gap-3">
          <h1 className="text-xl font-semibold">
            Каса{desk ? ` „${desk.name}“` : ''} — {periodLabel(ctx.period)}
          </h1>
          {desk ? (
            <span className="ml-auto flex items-center gap-3">
              <Link href={`/cash/book${q}`} className="text-accent underline">
                Касова книга
              </Link>
              {canPost && desk.isActive ? (
                <Link
                  href={`/cash/new${q}`}
                  className="rounded bg-accent px-3 py-1.5 font-medium text-accent-fg"
                >
                  Нов ордер
                </Link>
              ) : null}
            </span>
          ) : null}
        </div>
        {desks.length > 1 ? (
          <nav aria-label="Каси" className="mb-3 flex flex-wrap gap-2 text-sm">
            {desks.map((d) => (
              <Link
                key={d.id}
                href={`/cash?desk=${d.id}`}
                aria-current={d.id === desk?.id ? 'page' : undefined}
                className={`rounded border px-2 py-0.5 ${d.id === desk?.id ? 'border-accent font-semibold' : 'border-line'}`}
              >
                {d.name}
              </Link>
            ))}
          </nav>
        ) : null}
        {!desk ? (
          <EmptyState
            title="Няма въведена каса"
            next={
              canEdit
                ? 'Добавете касата и сметката ѝ от формата вдясно.'
                : 'Добавя я главният счетоводител.'
            }
          />
        ) : orders.length === 0 ? (
          <EmptyState
            title="Няма касови ордери за месеца"
            next={canPost ? 'Нов ордер: бутонът горе вдясно.' : ''}
          />
        ) : (
          <table className="w-full border-collapse text-sm" aria-label="Касови ордери">
            <thead>
              <tr className="border-b border-line-strong text-left text-xs text-fg-muted">
                <th className="px-2 py-1 font-normal">Ордер</th>
                <th className="px-2 py-1 font-normal">Дата</th>
                <th className="px-2 py-1 font-normal">Лице</th>
                <th className="px-2 py-1 font-normal">Основание</th>
                <th className="px-2 py-1 text-right font-normal">Приход</th>
                <th className="px-2 py-1 text-right font-normal">Разход</th>
                <th className="px-2 py-1 font-normal">Статия</th>
                <th className="px-2 py-1 font-normal" />
              </tr>
            </thead>
            <tbody>
              {orders.map((o) => {
                const title = `${CASH_ORDER_TITLE[o.kind]} № ${o.number}`;
                return (
                  <tr
                    key={o.id}
                    className={`border-b border-line ${o.status === 'annulled' ? 'text-fg-muted line-through' : ''}`}
                  >
                    <td className="px-2 py-1">
                      <Link href={`/cash/orders/${o.id}`} className="text-accent underline">
                        {o.kind === 'receipt' ? 'ПКО' : 'РКО'} № {o.number}
                      </Link>
                      {o.status === 'annulled' ? (
                        <span className="ml-1 text-xs">(анулиран)</span>
                      ) : null}
                    </td>
                    <td className="px-2 py-1 tabular-nums">{formatDate(o.orderDate)}</td>
                    <td className="px-2 py-1">{o.personName}</td>
                    <td className="px-2 py-1">{o.basis}</td>
                    <td className="px-2 py-1 text-right tabular-nums">
                      {o.kind === 'receipt' ? formatAmount(o.amount) : ''}
                    </td>
                    <td className="px-2 py-1 text-right tabular-nums">
                      {o.kind === 'payment' ? formatAmount(o.amount) : ''}
                    </td>
                    <td className="px-2 py-1 tabular-nums">{o.entryNumber ?? ''}</td>
                    <td className="px-2 py-1 no-underline">
                      {canPost && o.status === 'posted' ? (
                        <AnnulButton id={o.id} title={title} />
                      ) : null}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </section>
      {canEdit ? (
        <aside className="rounded border border-line p-4" aria-labelledby="new-desk">
          <h2 id="new-desk" className="mb-3 font-semibold">
            Нова каса
          </h2>
          <NewCashDeskForm
            accounts={accounts
              .filter((a) => a.isPostable && a.isActive)
              .map((a) => ({ id: a.id, label: `${a.code} ${a.name}` }))}
          />
        </aside>
      ) : null}
    </div>
  );
}
