import { can, formatAmount, formatDate, PAGE_ROWS } from '@kantora/domain';
import { carryForwardState, yearEndState } from '@kantora/db';
import Link from '@/components/Link';
import { EmptyState } from '@/components/ui';
import { getAppContext } from '@/lib/context';
import { appPool } from '@/lib/db';
import { loadAccounts } from '@/lib/ledger-data';
import {
  CarryForwardButton,
  ClosingAccountToggle,
  CloseYearForm,
  MarkByPrefix,
  OpenNextYear,
  UndoCarryForward,
  UndoYearClose,
} from './YearEndForms';
import { allowed } from '@/lib/allowed';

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
  if (!allowed(role, 'accounting.view')) {
    return (
      <EmptyState
        title="Нямате достъп до счетоводството"
        next="Обърнете се към собственика на кантората."
      />
    );
  }
  const tenant = { userId: ctx.user.id, officeId: ctx.office.id, companyId: ctx.company.id };
  const [st, accounts, cf] = await Promise.all([
    yearEndState(appPool, tenant, ctx.period.id),
    loadAccounts(tenant),
    carryForwardState(appPool, tenant, ctx.period.id),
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
          Началните салда на {st.nextYear} г.:{' '}
          <a href="#carry-forward" className="text-accent underline">
            пренос на салдата
          </a>{' '}
          след приключването.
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
              {p.lines.length > PAGE_ROWS ? (
                <p role="note" className="mt-3 mb-1">
                  На екрана са първите {PAGE_ROWS} от {p.lines.length.toLocaleString('bg-BG')} реда.
                  Сборовете и статията са от всички.
                </p>
              ) : null}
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
                  {p.lines.slice(0, PAGE_ROWS).map((l, i) => (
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

      <h2 id="carry-forward" className="mt-6 mb-2 text-lg font-semibold">
        Пренос на салдата в {st.nextYear} г.
      </h2>
      {cf ? (
        <div className="mb-6 text-sm">
          <p className="mb-2 max-w-3xl text-fg-muted">
            Една статия към {cf.to ? formatDate(cf.to.startDate) : `01.01.${st.nextYear}`} с
            началните салда: всяка сметка по контрагент, документ, обект и валута, със салдото си
            към {formatDate(st.year.endDate)}. Ако {st.year.year} г. се поправи след преноса, той се
            прави наново.
          </p>
          {cf.run ? (
            <div
              className={`rounded border p-4 ${cf.run.stale ? 'border-negative' : 'border-line bg-surface-raised'}`}
              role={cf.run.stale ? 'alert' : 'status'}
            >
              <p>
                Салдата са пренесени със{' '}
                <Link href={`/journal/${cf.run.entryId}`} className="text-accent underline">
                  статия № {cf.run.number}
                </Link>
                .
              </p>
              {cf.run.stale ? (
                <p className="mt-2 text-negative">
                  {st.year.year} г. е променена след преноса: началните салда на {st.nextYear} г.
                  вече не са равни на крайните. Направете преноса наново.
                </p>
              ) : null}
              {canClose && cf.to ? (
                <div className="flex flex-wrap gap-3">
                  {cf.run.stale ? (
                    <CarryForwardButton
                      year={cf.to.year}
                      date={formatDate(cf.to.startDate)}
                      redo
                      disabled={cf.blockers.length > 0}
                    />
                  ) : null}
                  <UndoCarryForward
                    date={formatDate(cf.to.startDate)}
                    locked={cf.to.januaryLocked}
                  />
                </div>
              ) : null}
            </div>
          ) : null}
          {cf.blockers.length > 0 && (!cf.run || cf.run.stale) ? (
            <ul
              className="mt-2 list-disc pl-5 text-negative"
              role="note"
              aria-label="Пречки за преноса"
            >
              {cf.blockers.map((b) => (
                <li key={b}>{b}</li>
              ))}
            </ul>
          ) : null}
          {cf.drafts > 0 && (!cf.run || cf.run.stale) ? (
            <p className="mt-2 text-negative" role="note">
              {st.year.year} г. има {cf.drafts} {cf.drafts === 1 ? 'чернова' : 'чернови'}: те не се
              пренасят.
            </p>
          ) : null}
          {cf.preview.oppositeSides.length > 0 ? (
            <p className="mt-2 text-negative" role="note">
              Валутното салдо е от другата страна на салдото в{' '}
              {cf.from.currency === 'EUR' ? 'евро' : 'лева'}:{' '}
              {[...new Set(cf.preview.oppositeSides.map((k) => k.code))].join(', ')}. Пренася се
              както е; проверете преоценката.
            </p>
          ) : null}
          {cf.quantityOnly.length > 0 ? (
            <p className="mt-2 text-negative" role="note">
              Има количество без стойност по сметки {cf.quantityOnly.join(', ')}. То не се пренася:
              началното салдо иска стойност. Проверете картоните им.
            </p>
          ) : null}
          {!cf.run && cf.preview.lines.length > 0 ? (
            <>
              {cf.preview.lines.length > PAGE_ROWS ? (
                <p role="note" className="mt-3 mb-1">
                  На екрана са първите {PAGE_ROWS} от{' '}
                  {cf.preview.lines.length.toLocaleString('bg-BG')} реда. Общо и статията са от
                  всички; всички редове са в аналитичните справки.
                </p>
              ) : null}
              <table className="mt-3 mb-1 w-full" aria-label="Начални салда за пренос">
                <thead>
                  <tr className="border-b border-line-strong text-left text-xs text-fg-muted">
                    <th className="px-2 py-1 font-normal">Сметка</th>
                    <th className="px-2 py-1 font-normal">Аналитичност</th>
                    <th className="px-2 py-1 text-right font-normal">Дебит</th>
                    <th className="px-2 py-1 text-right font-normal">Кредит</th>
                  </tr>
                </thead>
                <tbody>
                  {cf.preview.lines.slice(0, PAGE_ROWS).map((l, i) => (
                    <tr key={i} className="border-b border-line">
                      <td className="px-2 py-1">
                        {l.key.code} {l.key.name}
                      </td>
                      <td className="px-2 py-1 text-fg-muted">
                        {[
                          l.key.counterpartyName,
                          l.key.documentNumber,
                          l.currency && l.currencyAmount
                            ? `${formatAmount(l.currencyAmount)} ${l.currency}`
                            : null,
                        ]
                          .filter(Boolean)
                          .join(', ')}
                      </td>
                      <td className="px-2 py-1 text-right tabular-nums">
                        {l.side === 'D' ? formatAmount(l.amount) : ''}
                      </td>
                      <td className="px-2 py-1 text-right tabular-nums">
                        {l.side === 'C' ? formatAmount(l.amount) : ''}
                      </td>
                    </tr>
                  ))}
                  <tr className="font-semibold">
                    <td className="px-2 py-1" colSpan={2}>
                      Общо
                    </td>
                    <td className="px-2 py-1 text-right tabular-nums">
                      {formatAmount(cf.preview.debit)}
                    </td>
                    <td className="px-2 py-1 text-right tabular-nums">
                      {formatAmount(cf.preview.credit)}
                    </td>
                  </tr>
                </tbody>
              </table>
              {canClose && cf.to ? (
                <CarryForwardButton
                  year={cf.to.year}
                  date={formatDate(cf.to.startDate)}
                  redo={false}
                  disabled={cf.blockers.length > 0}
                />
              ) : null}
            </>
          ) : null}
        </div>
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
