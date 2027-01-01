import { can } from '@kantora/domain';
import Link from '@/components/Link';
import { ListView } from '@/components/list/ListView';
import { EmptyState } from '@/components/ui';
import { getAppContext } from '@/lib/context';
import { loadCounterpartyList, type ListParams } from '@/lib/lists/load';
import { CounterpartyActive, NewCounterpartyForm } from './forms';
import { allowed } from '@/lib/allowed';

/** Контрагенти of the company (ADR-0014). New ones also from the entry grid. */
export default async function CounterpartiesPage({
  searchParams,
}: {
  searchParams: Promise<ListParams>;
}) {
  const ctx = await getAppContext();
  const role = ctx.office?.role;
  if (!ctx.office || !ctx.company) {
    return (
      <EmptyState
        title="Изберете фирма"
        next="Контрагентите са отделни за всяка фирма:"
        shortcut="Ctrl+Shift+K"
      />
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
  const sp = await searchParams;
  const list = await loadCounterpartyList(
    { userId: ctx.user.id, officeId: ctx.office.id, companyId: ctx.company.id },
    ctx.company.name,
  );
  const canEdit = can(role, 'accounting.post');

  return (
    <div className="grid gap-6 lg:grid-cols-[1fr_20rem]">
      <section>
        <h1 className="mb-1 text-xl font-semibold">Контрагенти — {ctx.company.name}</h1>
        <p className="mb-4 text-sm text-fg-muted">
          Нов контрагент се добавя и направо от „Нова статия“. Неактивният остава в справките, но не
          се избира в нови статии.
        </p>
        <ListView
          list={list}
          params={sp}
          label="Контрагенти"
          what="контрагента"
          cells={{
            name: (c) => (
              <Link
                className="text-accent underline"
                href={`/counterparties/${c.id}`}
                title="Извлечение по контрагента"
              >
                {c.name}
              </Link>
            ),
            state: canEdit
              ? (c) => <CounterpartyActive id={c.id} active={c.isActive} />
              : undefined,
          }}
          empty={
            <EmptyState
              title="Още няма контрагенти"
              next={canEdit ? 'Добавете първия с формата вдясно.' : 'Счетоводителят ги добавя.'}
            />
          }
        />
      </section>
      {canEdit ? (
        <aside className="rounded border border-line bg-surface-raised p-4">
          <h2 className="mb-3 font-semibold">Нов контрагент</h2>
          <NewCounterpartyForm />
        </aside>
      ) : null}
    </div>
  );
}
