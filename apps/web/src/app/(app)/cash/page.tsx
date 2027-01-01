import { can, CASH_ORDER_TITLE } from '@kantora/domain';
import Link from '@/components/Link';
import { ListView } from '@/components/list/ListView';
import { EmptyState } from '@/components/ui';
import { getAppContext } from '@/lib/context';
import { loadAccounts } from '@/lib/ledger-data';
import { loadCash, type ListParams } from '@/lib/lists/load';
import { periodLabel } from '@/lib/period';
import { AnnulButton, NewCashDeskForm } from './forms';
import { allowed } from '@/lib/allowed';

/** Каса (ADR-0025): the orders of the month for a desk; the cash book; the desks. */
export default async function CashPage({ searchParams }: { searchParams: Promise<ListParams> }) {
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
  const sp = await searchParams;
  const [list, accounts] = await Promise.all([
    loadCash(tenant, ctx.company.name, ctx.period, sp),
    loadAccounts(tenant),
  ]);
  const desk = list?.desk;
  const desks = list?.desks ?? [];
  const canPost = can(role, 'accounting.post');
  const canEdit = can(role, 'company.edit');
  const q = desk ? `?desk=${desk.id}` : '';

  return (
    <div className="grid gap-6 lg:grid-cols-[1fr_20rem]">
      <section>
        <div className="mb-4 flex flex-wrap items-center gap-3">
          <h1 className="text-xl font-semibold">
            Каса{desk ? ` „${desk.name}“` : ''} — {list?.scope?.label ?? periodLabel(ctx.period)}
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
        {!list ? (
          <EmptyState
            title="Няма въведена каса"
            next={
              canEdit
                ? 'Добавете касата и сметката ѝ от формата вдясно.'
                : 'Добавя я главният счетоводител.'
            }
          />
        ) : (
          <ListView
            list={list}
            params={sp}
            label="Касови ордери"
            what="ордера"
            rowClass={(o) => (o.status === 'annulled' ? 'text-fg-muted line-through' : '')}
            cells={{
              order: (o) => (
                <>
                  <Link href={`/cash/orders/${o.id}`} className="text-accent underline">
                    {o.kind === 'receipt' ? 'ПКО' : 'РКО'} № {o.number}
                  </Link>
                  {o.status === 'annulled' ? (
                    <span className="ml-1 text-xs">(анулиран)</span>
                  ) : null}
                </>
              ),
            }}
            action={
              canPost
                ? (o) =>
                    o.status === 'posted' ? (
                      <AnnulButton id={o.id} title={`${CASH_ORDER_TITLE[o.kind]} № ${o.number}`} />
                    ) : null
                : undefined
            }
            empty={
              <EmptyState
                title="Няма касови ордери за месеца"
                next={canPost ? 'Нов ордер: бутонът горе вдясно.' : ''}
              />
            }
          />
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
