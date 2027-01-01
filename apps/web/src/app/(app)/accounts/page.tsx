import { can } from '@kantora/domain';
import Link from '@/components/Link';
import { ListView } from '@/components/list/ListView';
import { EmptyState } from '@/components/ui';
import { getAppContext } from '@/lib/context';
import { loadAccountList, type ListParams } from '@/lib/lists/load';
import { AccountNeed, AccountUnit } from '../counterparties/forms';
import { NewAccountForm } from './NewAccountForm';
import { allowed } from '@/lib/allowed';

export default async function AccountsPage({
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
        next="Сметкопланът е отделен за всяка фирма:"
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
  const list = await loadAccountList(
    { userId: ctx.user.id, officeId: ctx.office.id, companyId: ctx.company.id },
    ctx.company.name,
  );
  const canEdit = can(role, 'company.edit');

  return (
    <div className="grid gap-6 lg:grid-cols-[1fr_20rem]">
      <section>
        <h1 className="mb-1 text-xl font-semibold">Сметкоплан — {ctx.company.name}</h1>
        <p className="mb-4 text-sm text-fg-muted">
          Цял сметкоплан се внася от „Внос от Excel“; отделни сметки се добавят тук. Отметнатата
          аналитичност е задължителна при осчетоводяване по сметката (за статиите оттук нататък). За
          количества впишете мярка, напр. „кг“: редовете по сметката приемат и количество.
        </p>
        <p className="mb-4 text-sm">
          <Link href="/accounts/saft" className="text-accent underline">
            Съпоставяне със SAF-T
          </Link>{' '}
          <span className="text-fg-muted">(кодове на сметките по номенклатурата на НАП)</span>
        </p>
        <ListView
          list={list}
          params={sp}
          label="Сметкоплан"
          what="сметки"
          cells={{
            name: (a) => <span className={a.isPostable ? '' : 'font-semibold'}>{a.name}</span>,
            needs: canEdit
              ? (a) =>
                  a.isPostable ? (
                    <span
                      className="flex flex-wrap gap-x-3"
                      role="group"
                      aria-label={`Аналитичност на сметка ${a.code}`}
                    >
                      <AccountNeed
                        accountId={a.id}
                        need="counterparty"
                        label="контрагент"
                        checked={a.needs.counterparty}
                      />
                      <AccountNeed
                        accountId={a.id}
                        need="document"
                        label="документ"
                        checked={a.needs.document}
                      />
                      <AccountNeed
                        accountId={a.id}
                        need="cost_object"
                        label="обект"
                        checked={a.needs.costObject}
                      />
                      <AccountNeed
                        accountId={a.id}
                        need="currency"
                        label="валутна"
                        checked={a.isCurrency}
                      />
                      <AccountUnit accountId={a.id} code={a.code} unit={a.quantityUnit} />
                    </span>
                  ) : (
                    ''
                  )
              : undefined,
          }}
          empty={
            <EmptyState
              title="Още няма сметки"
              next={
                canEdit
                  ? 'Добавете сметките, по които ще осчетоводявате, с формата вдясно.'
                  : 'Главният счетоводител добавя сметките.'
              }
            />
          }
        />
      </section>
      {canEdit ? (
        <aside className="rounded border border-line bg-surface-raised p-4">
          <h2 className="mb-3 font-semibold">Нова сметка</h2>
          <NewAccountForm />
        </aside>
      ) : null}
    </div>
  );
}
