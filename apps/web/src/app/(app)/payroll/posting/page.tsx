import { can, formatAmount, PAYROLL_STATUS_LABEL, postingSides } from '@kantora/domain';
import {
  payrollPostingQueue,
  payrollPostingSettings,
  taxEqualisationPostingQueue,
} from '@kantora/db';
import Link from '@/components/Link';
import { EmptyState } from '@/components/ui';
import { getAppContext } from '@/lib/context';
import { appPool } from '@/lib/db';
import { loadAccounts } from '@/lib/ledger-data';
import { monthName } from '@/lib/payroll-register';
import { PostEqualisationButton, PostingSettingsForm, PostRunButton } from './forms';
import { allowed } from '@/lib/allowed';

/**
 * The payroll register in the ledger (ADR-0050): the accounts and the approved versions to
 * post. Accountants see the amounts by role, never the slips.
 */
export default async function PayrollPostingPage() {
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
  const canPost = can(role, 'accounting.post');
  const [settings, queue, eqQueue, accounts] = await Promise.all([
    payrollPostingSettings(appPool, tenant),
    payrollPostingQueue(appPool, tenant),
    taxEqualisationPostingQueue(appPool, tenant),
    loadAccounts(tenant),
  ]);
  return (
    <div className="max-w-5xl">
      <h1 className="mb-1 text-xl font-semibold">Заплати в счетоводството</h1>
      <p className="mb-4 text-sm text-fg-muted">
        Всяка одобрена ведомост се осчетоводява с една статия с последния ден на месеца. Тук се
        виждат само сборовете; фишовете виждат ТРЗ и собственикът.
        {can(role, 'payroll.view') ? (
          <>
            {' '}
            <Link className="text-accent underline" href="/payroll/runs">
              Към ведомостите
            </Link>
          </>
        ) : null}
      </p>

      <h2 className="mb-2 text-base font-semibold">Ведомости</h2>
      {queue.length === 0 ? (
        <p className="mb-6 text-sm text-fg-muted">Още няма одобрени ведомости.</p>
      ) : (
        <table
          className="mb-6 w-full border-collapse text-sm"
          aria-label="Ведомости за осчетоводяване"
        >
          <thead>
            <tr className="border-b border-line-strong text-left text-xs text-fg-muted">
              <th className="px-2 py-1 font-normal">Месец</th>
              <th className="px-2 py-1 font-normal">Версия</th>
              <th className="px-2 py-1 text-right font-normal">Сума на статията (€)</th>
              <th className="px-2 py-1 font-normal">Статия</th>
              <th className="px-2 py-1 font-normal">Действие</th>
            </tr>
          </thead>
          <tbody>
            {queue.map((x) => {
              const label = `ведомостта за ${monthName(x.year, x.month)}, версия ${x.version}`;
              const reverses = queue
                .filter((o) => o.year === x.year && o.month === x.month && o.todo === 'reverse')
                .map((o) => o.version);
              return (
                <tr key={x.id} className="border-b border-line align-top">
                  <td className="px-2 py-1">{monthName(x.year, x.month)}</td>
                  <td className="px-2 py-1">
                    {x.version} ({PAYROLL_STATUS_LABEL[x.status]})
                  </td>
                  <td className="px-2 py-1 text-right tabular-nums">
                    {x.posting ? formatAmount(postingSides(x.posting)[0].toFixed(2)) : '—'}
                  </td>
                  <td className="px-2 py-1">
                    {x.entryNumber !== null ? `№ ${x.entryNumber}` : '—'}
                    {x.reversalNumber !== null ? `, сторно № ${x.reversalNumber}` : ''}
                  </td>
                  <td className="px-2 py-1">
                    {x.todo === 'post' && canPost ? (
                      <PostRunButton id={x.id} label={label} reverses={reverses} />
                    ) : x.todo === 'post' ? (
                      'чака осчетоводяване'
                    ) : x.todo === 'reverse' ? (
                      'сторно с новата версия'
                    ) : x.posting === null ? (
                      'без суми: направете поправка'
                    ) : (
                      'осчетоводена'
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}

      <h2 className="mb-2 text-base font-semibold">Годишно изравняване на данъка</h2>
      {eqQueue.length === 0 ? (
        <p className="mb-6 text-sm text-fg-muted">Още няма одобрено изравняване.</p>
      ) : (
        <table
          className="mb-6 w-full border-collapse text-sm"
          aria-label="Изравнявания за осчетоводяване"
        >
          <thead>
            <tr className="border-b border-line-strong text-left text-xs text-fg-muted">
              <th className="px-2 py-1 font-normal">Година</th>
              <th className="px-2 py-1 font-normal">Версия</th>
              <th className="px-2 py-1 text-right font-normal">За удържане (€)</th>
              <th className="px-2 py-1 text-right font-normal">За връщане (€)</th>
              <th className="px-2 py-1 font-normal">Статия</th>
              <th className="px-2 py-1 font-normal">Действие</th>
            </tr>
          </thead>
          <tbody>
            {eqQueue.map((x) => (
              <tr key={x.id} className="border-b border-line align-top">
                <td className="px-2 py-1">{x.year}</td>
                <td className="px-2 py-1">
                  {x.version} ({PAYROLL_STATUS_LABEL[x.status]})
                </td>
                <td className="px-2 py-1 text-right tabular-nums">
                  {x.posting ? formatAmount(x.posting.withhold) : '—'}
                </td>
                <td className="px-2 py-1 text-right tabular-nums">
                  {x.posting ? formatAmount(x.posting.refund) : '—'}
                </td>
                <td className="px-2 py-1">
                  {x.entryNumber !== null ? `№ ${x.entryNumber}` : '—'}
                  {x.reversalNumber !== null ? `, сторно № ${x.reversalNumber}` : ''}
                </td>
                <td className="px-2 py-1">
                  {x.todo === 'post' && canPost ? (
                    <PostEqualisationButton
                      id={x.id}
                      label={`изравняването за ${x.year} г., версия ${x.version}`}
                      date={`31.01.${x.year + 1} г.`}
                    />
                  ) : x.todo === 'post' ? (
                    'чака осчетоводяване'
                  ) : x.todo === 'reverse' ? (
                    'сторно с новата версия'
                  ) : x.entryNumber !== null ? (
                    'осчетоводено'
                  ) : (
                    'няма разлики'
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      <h2 className="mb-2 text-base font-semibold">Сметки</h2>
      <p className="mb-3 text-sm text-fg-muted">
        Сметките с контрагент или обект не се приемат: статията е обобщена за всички служители.
      </p>
      <PostingSettingsForm
        canEdit={canPost}
        settings={settings}
        accounts={accounts
          .filter((a) => a.isPostable && a.isActive && !a.needs.counterparty && !a.needs.costObject)
          .map((a) => ({ id: a.id, label: `${a.code} ${a.name}` }))}
      />
    </div>
  );
}
