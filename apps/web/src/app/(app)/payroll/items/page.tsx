import {
  can,
  formatAmount,
  PAY_ITEM_KINDS,
  PAY_ITEM_RULE,
  PAYROLL_STATUS_LABEL,
  payItemTreatment,
} from '@kantora/domain';
import {
  laborContractsIn,
  payrollItems,
  payrollRuns,
  type LaborContractOption,
  type PayrollItemRow,
} from '@kantora/db';
import Link from '@/components/Link';
import { Button, EmptyState, inputClass } from '@/components/ui';
import { allowed } from '@/lib/allowed';
import { getAppContext } from '@/lib/context';
import { appPool } from '@/lib/db';
import { fieldKeys } from '@/lib/field-keys';
import { todaySofia } from '@/lib/fx/rates';
import { monthName } from '@/lib/payroll-register';
import { DeleteItemButton, NewItemForm, StopItemButton } from './forms';

const nameOf = (ym: string) => monthName(Number(ym.slice(0, 4)), Number(ym.slice(5, 7)));
const period = (x: PayrollItemRow) =>
  x.toMonth === x.fromMonth
    ? 'само този месец'
    : x.toMonth === null
      ? `всеки месец от ${nameOf(x.fromMonth)}`
      : `от ${nameOf(x.fromMonth)} до ${nameOf(x.toMonth)}`;
const contractName = (k: LaborContractOption) =>
  `${k.employeeName}${k.number ? ` (ТД № ${k.number})` : ''}`;

/** Additions to and deductions from the month's pay, for the whole company (ADR-0081). */
export default async function PayrollItemsPage({
  searchParams,
}: {
  searchParams: Promise<{ month?: string; contract?: string }>;
}) {
  const q = await searchParams;
  const ctx = await getAppContext();
  const role = ctx.office?.role;
  if (!ctx.office || !ctx.company) {
    return <EmptyState title="Изберете фирма" next="Смяна на фирма:" shortcut="Ctrl+Shift+K" />;
  }
  if (!allowed(role, 'payroll.view')) {
    return (
      <EmptyState
        title="Нямате достъп до ТРЗ"
        next="Добавките и удръжките виждат само ТРЗ и собственикът на кантората."
      />
    );
  }
  const asked = /^20\d{2}-(0[1-9]|1[0-2])$/.test(q.month ?? '') ? (q.month ?? '') : '';
  const month = asked >= '2026-01' ? asked : todaySofia().slice(0, 7);
  const tenant = { userId: ctx.user.id, officeId: ctx.office.id, companyId: ctx.company.id };
  const canEdit = can(role, 'payroll.edit');
  const [items, contracts, runs] = await Promise.all([
    payrollItems(appPool, tenant, fieldKeys(), { month }),
    laborContractsIn(appPool, tenant, month),
    payrollRuns(appPool, tenant, Number(month.slice(0, 4)), Number(month.slice(5, 7))),
  ]);
  const run = runs[0];

  return (
    <div className="grid gap-6 lg:grid-cols-[1fr_20rem]">
      <section>
        <h1 className="mb-1 text-xl font-semibold">Добавки и удръжки — {nameOf(month)}</h1>
        <p className="mb-3 text-sm text-fg-muted">
          Влизат сами в{' '}
          <Link className="text-accent underline" href={`/payroll/runs?month=${month}`}>
            ведомостта
          </Link>
          , когато я изчислите.
        </p>
        <form method="get" className="mb-4 flex items-end gap-2" aria-label="Избор на месец">
          <div className="flex flex-col gap-1">
            <label htmlFor="items-month" className="text-xs text-fg-muted">
              Месец
            </label>
            <input
              id="items-month"
              name="month"
              type="month"
              min="2026-01"
              defaultValue={month}
              className={inputClass}
            />
          </div>
          <Button type="submit" variant="secondary" inline>
            Покажи
          </Button>
        </form>
        {run ? (
          <p className="mb-4 rounded border border-line-strong p-2 text-sm">
            Ведомостта за месеца вече е изчислена (версия {run.version},{' '}
            {PAYROLL_STATUS_LABEL[run.status]}).{' '}
            {run.status === 'draft'
              ? 'След промяна тук преизчислете черновата.'
              : 'Промяна тук влиза в нея само с поправка (нова версия).'}
          </p>
        ) : null}
        {(['addition', 'deduction'] as const).map((group) => {
          const rows = items.filter((x) => PAY_ITEM_RULE[x.kind].group === group);
          const title = group === 'addition' ? 'Добавки' : 'Удръжки';
          return (
            <section key={group} className="mb-6">
              <h2 className="mb-2 font-semibold">{title}</h2>
              {rows.length === 0 ? (
                <p className="text-sm text-fg-muted">Няма за този месец.</p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full border-collapse text-sm" aria-label={title}>
                    <thead>
                      <tr className="border-b border-line-strong text-left text-xs text-fg-muted">
                        <th className="px-2 py-1 font-normal">Служител</th>
                        <th className="px-2 py-1 font-normal">Вид</th>
                        <th className="px-2 py-1 font-normal">За кога</th>
                        <th className="px-2 py-1 text-right font-normal">Сума (€)</th>
                        {canEdit ? <th className="px-2 py-1 font-normal">Действие</th> : null}
                      </tr>
                    </thead>
                    <tbody>
                      {rows.map((x) => {
                        const label = `${PAY_ITEM_RULE[x.kind].label}, ${x.employeeName}`;
                        return (
                          <tr key={x.id} className="border-b border-line align-top">
                            <td className="px-2 py-1">
                              <Link
                                href={`/payroll/employees/${x.employeeId}`}
                                className="underline"
                              >
                                {x.employeeName}
                              </Link>
                              {x.contractNumber ? (
                                <div className="text-xs text-fg-muted">ТД № {x.contractNumber}</div>
                              ) : null}
                            </td>
                            <td className="px-2 py-1">
                              {PAY_ITEM_RULE[x.kind].label}
                              {x.note ? `: ${x.note}` : ''}
                              <div className="text-xs text-fg-muted">
                                {group === 'addition' ? `${payItemTreatment(x.kind)} ` : ''}
                                {PAY_ITEM_RULE[x.kind].basis}
                              </div>
                            </td>
                            <td className="px-2 py-1">{period(x)}</td>
                            <td className="px-2 py-1 text-right tabular-nums">
                              {formatAmount(x.amount)}
                              {x.kind === 'permanent' ? (
                                <div className="text-xs text-fg-muted">за пълен месец</div>
                              ) : null}
                            </td>
                            {canEdit ? (
                              <td className="px-2 py-1">
                                <span className="flex flex-wrap gap-2">
                                  {x.toMonth === null || x.toMonth > month ? (
                                    <StopItemButton
                                      id={x.id}
                                      label={label}
                                      month={month}
                                      monthName={nameOf(month)}
                                    />
                                  ) : null}
                                  <DeleteItemButton id={x.id} label={label} />
                                </span>
                              </td>
                            ) : null}
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          );
        })}
      </section>
      {canEdit ? (
        <aside>
          <section aria-labelledby="new-item">
            <h2 id="new-item" className="mb-3 font-semibold">
              Нова добавка или удръжка
            </h2>
            {contracts.length === 0 ? (
              <p className="text-sm text-fg-muted">
                За {nameOf(month)} няма действащ трудов договор. Първо{' '}
                <Link className="text-accent underline" href="/payroll/employees">
                  добавете служител
                </Link>
                .
              </p>
            ) : (
              <NewItemForm
                key={month}
                month={month}
                monthName={nameOf(month)}
                contract={contracts.find((k) => k.id === q.contract)?.id ?? ''}
                contracts={contracts.map((k) => ({ id: k.id, label: contractName(k) }))}
                kinds={PAY_ITEM_KINDS.map((kind) => {
                  const r = PAY_ITEM_RULE[kind];
                  return {
                    kind,
                    label: r.label,
                    group: r.group,
                    recurring: r.recurring,
                    about: [payItemTreatment(kind), r.hint, `(${r.basis})`]
                      .filter(Boolean)
                      .join(' '),
                  };
                })}
              />
            )}
          </section>
        </aside>
      ) : null}
    </div>
  );
}
