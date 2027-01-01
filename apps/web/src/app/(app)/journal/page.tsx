import { can } from '@kantora/domain';
import Link from '@/components/Link';
import { ListView } from '@/components/list/ListView';
import { Badge, EmptyState } from '@/components/ui';
import { getAppContext } from '@/lib/context';
import { loadJournal, type ListParams } from '@/lib/lists/load';
import { periodLabel } from '@/lib/period';
import { OpenYearButton } from './OpenYearButton';
import { PeriodLockButton } from './PeriodLockButton';
import { allowed } from '@/lib/allowed';

export default async function JournalPage({ searchParams }: { searchParams: Promise<ListParams> }) {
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
  const period = ctx.period;
  const tenant = { userId: ctx.user.id, officeId: ctx.office.id, companyId: ctx.company.id };
  const sp = await searchParams;
  const list = await loadJournal(tenant, ctx.company.name, period, sp);
  const canPost = can(role, 'accounting.post') && !period.locked;

  const firstYear = Math.min(...ctx.periods.map((p) => p.year));

  return (
    <div className="max-w-6xl">
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <h1 className="text-xl font-semibold">
          Статии — {list.scope?.label}{' '}
          {period.locked && !list.scope?.year ? <Badge kind="locked" /> : null}
        </h1>
        <span className="ml-auto flex items-center gap-3">
          <Link href="/journal/templates" className="text-accent underline">
            Шаблони
          </Link>
          <Link href="/journal/revaluation" className="text-accent underline">
            Преоценка на валути
          </Link>
          <Link href="/journal/euro-conversion" className="text-accent underline">
            Превалутиране BGN → EUR
          </Link>
          {canPost ? (
            <Link
              href="/journal/new"
              className="rounded bg-accent px-3 py-1.5 font-medium text-accent-fg"
            >
              Нова статия (F2)
            </Link>
          ) : null}
          {can(role, 'company.edit') ? <OpenYearButton year={firstYear - 1} /> : null}
          {can(role, 'period.lock') ? (
            <PeriodLockButton
              periodId={period.id}
              locked={period.locked}
              label={periodLabel(period)}
            />
          ) : null}
        </span>
      </div>
      <ListView
        list={list}
        params={sp}
        label="Статии"
        what="статии"
        cells={{
          number: (r) => (
            <Link href={`/journal/${r.id}`} className="text-accent underline">
              {r.number}
            </Link>
          ),
          state: (r) =>
            r.reverses_entry_id ? (
              <Badge kind="warning">Сторно</Badge>
            ) : r.reversed_by ? (
              <Badge kind="reversed" />
            ) : (
              <Badge kind="posted" />
            ),
        }}
        empty={
          <EmptyState
            title={`Няма осчетоводени статии за ${periodLabel(period)}`}
            next={canPost ? 'Въведете първата с' : 'Изберете друг период с Alt+P.'}
            {...(canPost ? { shortcut: 'F2' } : {})}
          />
        }
      />
    </div>
  );
}
