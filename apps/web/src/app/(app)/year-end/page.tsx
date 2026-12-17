import { can, formatAmount, formatDate, isRole } from '@kantora/domain';
import { yearEndState } from '@kantora/db';
import Link from 'next/link';
import { EmptyState } from '@/components/ui';
import { getAppContext } from '@/lib/context';
import { appPool } from '@/lib/db';
import { loadAccounts } from '@/lib/ledger-data';
import {
  ClosingAccountToggle,
  CloseYearForm,
  MarkByPrefix,
  OpenNextYear,
  UndoYearClose,
} from './YearEndForms';

/**
 * Годишно приключване на избраната година (ADR-0038): откриване на следващата година и
 * приключване на приходите и разходите към сметката за финансовия резултат.
 */
export default async function YearEndPage() {
  const ctx = await getAppContext();
  const role = ctx.office?.role;
  if (!ctx.office || !ctx.company || !ctx.period) {
    return (
      <EmptyState title="Изберете фирма и период" next="Смяна на фирма:" shortcut="Ctrl+Shift+K" />
    );
  }
  if (!isRole(role) || !can(role, 'accounting.view')) {
    return (
      <EmptyState
        title="Нямате достъп до счетоводството"
        next="Обърнете се към собственика на кантората."
      />
    );
  }
  const tenant = { userId: ctx.user.id, officeId: ctx.office.id, companyId: ctx.company.id };
  const [st, accounts] = await Promise.all([
    yearEndState(appPool, tenant, ctx.period.id),
    loadAccounts(tenant),
  ]);
  if (!st) {
    return (
      <EmptyState title="Периодът не е намерен" next="Изберете друг период:" shortcut="Alt+P" />
    );
  }
  const canEdit = can(role, 'company.edit');
  const canClose = can(role, 'period.lock');
  const options = accounts
    .filter((a) => a.isPostable && a.isActive)
    .map((a) => ({ id: a.id, label: `${a.code} ${a.name}` }));
  const cur = st.year.currency;
  const p = st.preview;
  const marked = st.accounts.filter((a) => a.closes);
  const unmarked = st.accounts.filter((a) => !a.closes);

  return (
    <section className="max-w-4xl">
      <h1 className="mb-1 text-xl font-semibold">Годишно приключване {st.year.year} г.</h1>
      <p className="mb-4 text-sm text-fg-muted">
        Друга година: <kbd>Alt</kbd>+<kbd>P</kbd>. Суми в {cur}.
      </p>

      <h2 className="mb-2 text-lg font-semibold">Следваща година</h2>
      <div className="mb-6 text-sm">
        {st.nextYearExists ? (
          <p>{st.nextYear} г. е открита с 12 месеца.</p>
        ) : canEdit ? (
          <OpenNextYear year={st.nextYear} />
        ) : (
          <p>{st.nextYear} г. още не е открита.</p>
        )}
        <p className="mt-1 text-fg-muted">
          Пренасянето на началните салда в {st.nextYear} г. още не е готово.
        </p>
      </div>

      <h2 className="mb-2 text-lg font-semibold">Данъчен финансов резултат</h2>
      <p className="mb-6 text-sm">
        <Link href="/year-end/tax" className="text-accent underline">
          Корпоративен данък и данни за годишната данъчна декларация
        </Link>
        <span className="text-fg-muted">: запишете данъка преди приключването.</span>
      </p>

      <h2 className="mb-2 text-lg font-semibold">Годишен финансов отчет</h2>
      <p className="mb-6 text-sm">
        <Link href="/year-end/statements" className="text-accent underline">
          Баланс и отчет за приходите и разходите, данни за НСИ
        </Link>
        <span className="text-fg-muted">: еднакви са преди и след приключването.</span>
      </p>

      <h2 className="mb-2 text-lg font-semibold">Приключване на приходите и разходите</h2>
      {st.close ? (
        <div
          className="mb-4 rounded border border-line bg-surface-raised p-4 text-sm"
          role="status"
        >
          <p>
            Годината е приключена със{' '}
            <Link href={`/journal/${st.close.entryId}`} className="text-accent underline">
              статия № {st.close.number}
            </Link>{' '}
            към {formatDate(st.year.endDate)}, финансов резултат по сметка {st.close.resultAccount}.
          </p>
          {st.close.stale ? (
            <p className="mt-2 text-negative">
              След приключването отбелязаните сметки отново имат салда (нови статии или нови
              отметки). Отменете приключването и приключете отново.
            </p>
          ) : null}
          {canClose ? <UndoYearClose locked={st.december.locked} /> : null}
        </div>
      ) : null}

      {!st.close || st.close.stale ? (
        <>
          {st.drafts > 0 ? (
            <p className="mb-3 text-sm text-negative" role="note">
              Годината има {st.drafts} {st.drafts === 1 ? 'чернова' : 'чернови'}: те не влизат в
              приключването.
            </p>
          ) : null}
          {st.december.locked ? (
            <p className="mb-3 text-sm text-negative" role="note">
              Декември {st.year.year} е заключен: приключването не може да се запише.
            </p>
          ) : null}
          {p.lines.length > 0 ? (
            <>
              <dl className="mb-3 grid max-w-md grid-cols-[1fr_auto] gap-x-4 gap-y-1 text-sm">
                <dt>Приходи (кредитни салда)</dt>
                <dd className="text-right tabular-nums">{formatAmount(p.revenue)}</dd>
                <dt>Разходи (дебитни салда)</dt>
                <dd className="text-right tabular-nums">{formatAmount(p.expense)}</dd>
                <dt className="font-semibold">
                  {p.profit.startsWith('-') ? 'Загуба' : 'Печалба'} преди данъци
                </dt>
                <dd className="text-right font-semibold tabular-nums">
                  {formatAmount(p.profit.replace('-', ''))}
                </dd>
              </dl>
              <table className="mb-3 w-full text-sm" aria-label="Статия за приключването">
                <thead>
                  <tr className="border-b border-line-strong text-left text-xs text-fg-muted">
                    <th className="px-2 py-1 font-normal">Сметка</th>
                    <th className="px-2 py-1 font-normal">Аналитичност</th>
                    <th className="px-2 py-1 text-right font-normal">Дебит</th>
                    <th className="px-2 py-1 text-right font-normal">Кредит</th>
                  </tr>
                </thead>
                <tbody>
                  {p.lines.map((l, i) => (
                    <tr key={i} className="border-b border-line">
                      <td className="px-2 py-1">
                        {l.key.code} {l.key.name}
                      </td>
                      <td className="px-2 py-1 text-fg-muted">
                        {[l.key.counterpartyName, l.key.documentNumber].filter(Boolean).join(', ')}
                      </td>
                      <td className="px-2 py-1 text-right tabular-nums">
                        {l.side === 'D' ? formatAmount(l.amount) : ''}
                      </td>
                      <td className="px-2 py-1 text-right tabular-nums">
                        {l.side === 'C' ? formatAmount(l.amount) : ''}
                      </td>
                    </tr>
                  ))}
                  {p.result ? (
                    <tr className="border-b border-line font-semibold">
                      <td className="px-2 py-1" colSpan={2}>
                        Сметка за финансовия резултат
                      </td>
                      <td className="px-2 py-1 text-right tabular-nums">
                        {p.result.side === 'D' ? formatAmount(p.result.amount) : ''}
                      </td>
                      <td className="px-2 py-1 text-right tabular-nums">
                        {p.result.side === 'C' ? formatAmount(p.result.amount) : ''}
                      </td>
                    </tr>
                  ) : null}
                </tbody>
              </table>
              {canClose && !st.close ? (
                <CloseYearForm
                  accounts={options}
                  defaultAccountId={st.lastResultAccountId}
                  date={formatDate(st.year.endDate)}
                />
              ) : null}
            </>
          ) : (
            <p className="mb-3 text-sm">
              {marked.length === 0
                ? 'Отбележете по-долу сметките за приходи и разходи, които се приключват.'
                : 'Отбелязаните сметки нямат салда за приключване.'}
            </p>
          )}
        </>
      ) : null}

      <h2 className="mt-6 mb-2 text-lg font-semibold">Сметки, които се приключват</h2>
      <p className="mb-2 max-w-3xl text-sm text-fg-muted">
        Отметката е в сметкоплана на фирмата и важи за всяка година. Показани са отбелязаните сметки
        и всички сметки със салдо през {st.year.year} г.
      </p>
      {canEdit ? <MarkByPrefix /> : null}
      <table className="w-full text-sm" aria-label="Сметки и салда за годината">
        <thead>
          <tr className="border-b border-line text-left text-xs text-fg-muted">
            <th className="py-1 pr-3 font-normal">Приключва се</th>
            <th className="py-1 pr-3 font-normal">Сметка</th>
            <th className="py-1 text-right font-normal">Салдо (Дт − Кт)</th>
          </tr>
        </thead>
        <tbody>
          {[...marked, ...unmarked].map((a) => (
            <tr key={a.id} className="border-b border-line">
              <td className="py-1 pr-3">
                <ClosingAccountToggle
                  id={a.id}
                  closes={a.closes}
                  label={`${a.code} ${a.name}`}
                  disabled={!canEdit}
                />
              </td>
              <td className="py-1 pr-3">
                {a.code} {a.name}
              </td>
              <td className="py-1 text-right tabular-nums">{formatAmount(a.balance)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}
