import { can, isRole } from '@kantora/domain';
import { lastAuditCheck, withTenant } from '@kantora/db';
import Link from '@/components/Link';
import { Badge, EmptyState, Kbd } from '@/components/ui';
import type { PoolClient } from 'pg';
import { getAppContext } from '@/lib/context';
import { appPool } from '@/lib/db';
import { periodLabel } from '@/lib/period';
import { AuditCheckAlert } from './audit/AuditCheckStatus';

export default async function HomePage() {
  const ctx = await getAppContext();
  const role = ctx.office?.role;
  // The owner learns of a changed audit log here, without opening it (ADR-0067).
  const check =
    ctx.office && isRole(role) && can(role, 'audit.view')
      ? await withTenant(appPool, { userId: ctx.user.id, officeId: ctx.office.id }, lastAuditCheck)
      : null;
  const progress =
    ctx.office && ctx.company && isRole(role) && can(role, 'accounting.view')
      ? await withTenant(
          appPool,
          { userId: ctx.user.id, officeId: ctx.office.id, companyId: ctx.company.id },
          companyProgress,
        )
      : null;
  return (
    <>
      {check && check.result !== 'ok' ? <AuditCheckAlert check={check} link /> : null}
      <Home ctx={ctx} progress={progress} />
    </>
  );
}

type Progress = {
  accounts: boolean;
  opening: boolean;
  vat: boolean;
  bank: boolean;
  entry: boolean;
};

/** What of the first steps is done, from the company's own data. */
async function companyProgress(c: PoolClient): Promise<Progress> {
  const r = await c.query<Progress>(
    `SELECT EXISTS (SELECT FROM app.account) AS accounts,
            EXISTS (SELECT FROM app.import_run WHERE opening_year_id IS NOT NULL)
              OR EXISTS (SELECT FROM app.carry_forward_run)
              OR EXISTS (SELECT FROM app.euro_conversion_run) AS opening,
            EXISTS (SELECT FROM app.vat_setting) AS vat,
            EXISTS (SELECT FROM app.bank_account) OR EXISTS (SELECT FROM app.cash_desk) AS bank,
            EXISTS (SELECT FROM app.journal_entry
                    WHERE status = 'posted' AND import_run_id IS NULL) AS entry`,
  );
  const row = r.rows[0];
  if (!row) throw new Error('No progress row');
  return row;
}

const FIRST_STEPS: { id: keyof Progress; href: string; label: string; hint: string }[] = [
  {
    id: 'accounts',
    href: '/import',
    label: 'Сметкоплан',
    hint: 'внос от Excel, а отделни сметки и на ръка',
  },
  {
    id: 'opening',
    href: '/import',
    label: 'Начални салда',
    hint: 'внос от Excel; за нова фирма без салда пропуснете',
  },
  {
    id: 'vat',
    href: '/vat/settings',
    label: 'Настройки на ДДС',
    hint: 'само за фирма по ДДС',
  },
  {
    id: 'bank',
    href: '/bank',
    label: 'Банкова сметка или каса',
    hint: 'за извлечения и касови ордери',
  },
  { id: 'entry', href: '/journal/new', label: 'Първа статия', hint: 'F2 от всеки екран' },
];

const MONTH = [
  ['/vat', 'Документи по ДДС'],
  ['/bank', 'Банка'],
  ['/cash', 'Каса'],
  ['/journal', 'Статии'],
  ['/vat/reconciliation', 'Равняване на ДДС'],
  ['/vat/return', 'Справка-декларация'],
  ['/reports/trial-balance', 'Оборотна ведомост'],
] as const;

function Home({
  ctx,
  progress,
}: {
  ctx: Awaited<ReturnType<typeof getAppContext>>;
  progress: Progress | null;
}) {
  const role = ctx.office?.role;
  if (ctx.companies.length === 0 && !(isRole(role) && can(role, 'company.create'))) {
    return (
      <EmptyState
        title="Още нямате достъп до фирми"
        next="Собственикът на кантората дава достъп от страницата „Екип“. Помолете го да ви добави."
      />
    );
  }
  if (ctx.companies.length === 0) {
    return (
      <EmptyState
        title="В кантората още няма фирми"
        next="Създайте първата фирма-клиент от страницата „Фирми“"
        shortcut="g f"
      />
    );
  }
  if (!ctx.company) {
    return (
      <EmptyState
        title="Изберете фирма, с която да работите"
        next="Търсене по име или ЕИК, на кирилица или латиница:"
        shortcut="Ctrl+Shift+K"
      />
    );
  }
  return (
    <div>
      <h1 className="mb-1 text-xl font-semibold">{ctx.company.name}</h1>
      <p className="mb-6 text-sm text-fg-muted">
        {ctx.company.eik ? `ЕИК ${ctx.company.eik} · ` : ''}
        {ctx.period ? `период ${periodLabel(ctx.period)}, ${ctx.period.ledgerCurrency}` : ''}
      </p>
      {progress && !progress.entry ? (
        <section className="max-w-2xl" aria-label="Първи стъпки">
          <h2 className="mb-2 font-semibold">Първи стъпки</h2>
          <ol className="flex flex-col gap-2 text-sm">
            {FIRST_STEPS.map((s) => (
              <li
                key={s.id}
                className="flex items-center justify-between gap-4 rounded border border-line px-3 py-2"
              >
                <span>
                  <Link className="text-accent underline" href={s.href}>
                    {s.label}
                  </Link>{' '}
                  <span className="text-fg-muted">({s.hint})</span>
                </span>
                {progress[s.id] ? <Badge kind="posted">Готово</Badge> : null}
              </li>
            ))}
          </ol>
        </section>
      ) : progress ? (
        <section className="max-w-2xl" aria-label="Работа за месеца">
          <h2 className="mb-2 font-semibold">Работа за месеца</h2>
          <ul className="flex flex-wrap gap-2 text-sm">
            {MONTH.map(([href, label]) => (
              <li key={href}>
                <Link className="block rounded border border-line px-3 py-1.5" href={href}>
                  {label}
                </Link>
              </li>
            ))}
          </ul>
        </section>
      ) : (
        <p className="text-sm">
          <Link className="text-accent underline" href="/payroll/employees">
            Служители
          </Link>{' '}
          ·{' '}
          <Link className="text-accent underline" href="/payroll/runs">
            Ведомости
          </Link>
        </p>
      )}
      <p className="mt-6 text-sm text-fg-muted">
        <Link
          className="text-accent underline"
          href={progress && !progress.entry ? '/help/first-steps' : '/help/month'}
        >
          {progress && !progress.entry ? 'Първите стъпки подробно' : 'Месецът стъпка по стъпка'}
        </Link>{' '}
        · помощ за всеки екран: <Kbd>F1</Kbd> · търсене: <Kbd>Ctrl</Kbd>+<Kbd>K</Kbd>
      </p>
    </div>
  );
}
