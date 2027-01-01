import { can, formatAmount, PAYROLL_STATUS_LABEL } from '@kantora/domain';
import { payrollRun, payrollRuns } from '@kantora/db';
import Link from '@/components/Link';
import { Badge, Button, EmptyState, inputClass } from '@/components/ui';
import { getAppContext } from '@/lib/context';
import { appPool } from '@/lib/db';
import { fieldKeys } from '@/lib/field-keys';
import { todaySofia } from '@/lib/fx/rates';
import { monthName } from '@/lib/payroll-register';
import { ApproveRunButton, CalculateRunForm, DeleteDraftButton } from './run-forms';
import { allowed } from '@/lib/allowed';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const when = (iso: string) =>
  new Intl.DateTimeFormat('bg-BG', {
    dateStyle: 'short',
    timeStyle: 'short',
    timeZone: 'Europe/Sofia',
  }).format(new Date(iso));

/** The payroll register by month (ADR-0049): calculate → review → approve; versions. */
export default async function PayrollRunsPage({
  searchParams,
}: {
  searchParams: Promise<{ month?: string; run?: string }>;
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
        next="Ведомостите виждат само ТРЗ и собственикът на кантората."
      />
    );
  }
  const month = /^\d{4}-\d{2}$/.test(q.month ?? '') ? (q.month ?? '') : todaySofia().slice(0, 7);
  const [y = 2026, m = 1] = month.split('-').map(Number);
  const tenant = { userId: ctx.user.id, officeId: ctx.office.id, companyId: ctx.company.id };
  const canEdit = can(role, 'payroll.edit');
  const runs = y >= 2026 ? await payrollRuns(appPool, tenant, y, m) : [];
  const picked =
    runs.find((r) => r.id === q.run && UUID.test(q.run)) ??
    runs.find((r) => r.status === 'draft') ??
    runs.find((r) => r.status === 'approved') ??
    runs[0];
  const run = picked ? await payrollRun(appPool, tenant, fieldKeys(), picked.id) : null;
  const draft = runs.find((r) => r.status === 'draft');
  const approved = runs.find((r) => r.status === 'approved');
  const runLabel = (v: number) => `ведомостта за ${monthName(y, m)}, версия ${v}`;

  return (
    <div>
      <h1 className="mb-3 text-xl font-semibold">Ведомости за заплати</h1>
      <form method="get" className="mb-4 flex items-end gap-2" aria-label="Избор на месец">
        <div className="flex flex-col gap-1">
          <label htmlFor="runs-month" className="text-xs text-fg-muted">
            Месец
          </label>
          <input
            id="runs-month"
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

      {y >= 2026 ? (
        <p className="mb-4 text-sm">
          <Link className="text-accent underline" href={`/payroll/items?month=${month}`}>
            Добавки и удръжки за месеца
          </Link>
        </p>
      ) : null}
      {y < 2026 ? (
        <p className="text-sm text-fg-muted">Ведомости се изчисляват от януари 2026 г.</p>
      ) : (
        <>
          {canEdit ? (
            <CalculateRunForm
              year={y}
              month={m}
              needsReason={!draft && approved !== undefined}
              hasDraft={draft !== undefined}
            />
          ) : null}

          {runs.length === 0 ? (
            <p className="text-sm text-fg-muted">
              За {monthName(y, m)} още няма ведомост. Изчислете я: трудовите договори и плащанията
              по граждански договори за месеца влизат сами.
            </p>
          ) : (
            <nav aria-label="Версии" className="mb-4 flex flex-wrap gap-2 text-sm">
              {runs.map((r) => (
                <Link
                  key={r.id}
                  href={`/payroll/runs?month=${month}&run=${r.id}`}
                  aria-current={r.id === run?.id ? 'page' : undefined}
                  className={`rounded border px-2 py-1 ${r.id === run?.id ? 'border-line-strong bg-surface-selected' : 'border-line'}`}
                >
                  Версия {r.version}: {PAYROLL_STATUS_LABEL[r.status]}
                </Link>
              ))}
            </nav>
          )}

          {run ? (
            <section aria-label={`Ведомост, версия ${run.version}`}>
              <div className="mb-2 flex flex-wrap items-center gap-3 text-sm">
                <Badge
                  kind={
                    run.status === 'approved'
                      ? 'posted'
                      : run.status === 'draft'
                        ? 'draft'
                        : 'reversed'
                  }
                >
                  {PAYROLL_STATUS_LABEL[run.status]}
                </Badge>
                <span className="text-fg-muted">
                  Изчислена {when(run.calculatedAt)}
                  {run.approvedAt ? ` · одобрена ${when(run.approvedAt)}` : ''}
                  {run.reason ? ` · ${run.reason}` : ''}
                  {run.status === 'approved'
                    ? run.posted
                      ? ' · осчетоводена'
                      : ' · чака осчетоводяване от счетоводител'
                    : run.status === 'superseded' && run.posted
                      ? run.reversed
                        ? ' · статията е сторнирана'
                        : ' · статията се сторнира с новата версия'
                      : ''}
                </span>
                <a className="text-accent underline" href={`/payroll-export/${run.id}?format=xlsx`}>
                  Excel
                </a>
                <a className="text-accent underline" href={`/payroll-export/${run.id}?format=pdf`}>
                  PDF
                </a>
                {canEdit && run.status === 'draft' ? (
                  <>
                    <ApproveRunButton id={run.id} label={runLabel(run.version)} />
                    <DeleteDraftButton id={run.id} month={month} />
                  </>
                ) : null}
              </div>
              {run.slips.some((s) => s.warnings?.length) ? (
                <p role="note" className="mb-2 text-sm text-warning">
                  Има предупреждения към фишове. Прегледайте ги преди одобрение.
                </p>
              ) : null}
              <div className="overflow-x-auto">
                <table className="w-full border-collapse text-sm" aria-label="Ведомост">
                  <thead>
                    <tr className="border-b border-line-strong text-left text-xs text-fg-muted">
                      <th className="px-2 py-1 font-normal">№</th>
                      <th className="px-2 py-1 font-normal">Служител</th>
                      <th className="px-2 py-1 font-normal">Договор</th>
                      <th className="px-2 py-1 text-right font-normal">Брутно</th>
                      <th className="px-2 py-1 text-right font-normal">Осиг. служител</th>
                      <th className="px-2 py-1 text-right font-normal">Данък</th>
                      <th className="px-2 py-1 text-right font-normal">За получаване</th>
                      <th className="px-2 py-1 text-right font-normal">Осиг. работодател</th>
                      <th className="px-2 py-1 font-normal">Фиш</th>
                    </tr>
                  </thead>
                  <tbody>
                    {run.slips.map((s) => (
                      <tr key={s.id} className="border-b border-line align-top">
                        <td className="px-2 py-1 tabular-nums">{s.position}</td>
                        <td className="px-2 py-1">
                          <Link href={`/payroll/employees/${s.employeeId}`} className="underline">
                            {s.employeeName}
                          </Link>
                          <div className="text-xs text-fg-muted">{s.summary}</div>
                          {s.warnings?.map((w) => (
                            <div key={w} className="text-xs text-warning">
                              {w}
                            </div>
                          ))}
                        </td>
                        <td className="px-2 py-1">{s.contractLabel}</td>
                        <td className="px-2 py-1 text-right tabular-nums">
                          {formatAmount(s.gross)}
                        </td>
                        <td className="px-2 py-1 text-right tabular-nums">
                          {formatAmount(s.employeeContributions)}
                        </td>
                        <td className="px-2 py-1 text-right tabular-nums">{formatAmount(s.tax)}</td>
                        <td className="px-2 py-1 text-right tabular-nums">
                          {formatAmount(s.payable)}
                          {s.payable !== s.net ? (
                            <div className="text-xs text-fg-muted">от {formatAmount(s.net)}</div>
                          ) : null}
                        </td>
                        <td className="px-2 py-1 text-right tabular-nums">
                          {formatAmount(s.employerContributions)}
                        </td>
                        <td className="px-2 py-1">
                          <a
                            className="text-accent underline"
                            href={`/payroll-export/${run.id}?format=pdf&slip=${s.id}`}
                            aria-label={`PDF: фиш на ${s.employeeName}, ${s.contractLabel}`}
                          >
                            PDF
                          </a>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr className="border-t border-line-strong font-semibold">
                      <td className="px-2 py-1" />
                      <td className="px-2 py-1">Общо</td>
                      <td className="px-2 py-1">
                        {run.slips.length} {run.slips.length === 1 ? 'фиш' : 'фиша'}
                      </td>
                      <td className="px-2 py-1 text-right tabular-nums">
                        {formatAmount(run.totals.gross)}
                      </td>
                      <td className="px-2 py-1 text-right tabular-nums">
                        {formatAmount(run.totals.employeeContributions)}
                      </td>
                      <td className="px-2 py-1 text-right tabular-nums">
                        {formatAmount(run.totals.tax)}
                      </td>
                      <td className="px-2 py-1 text-right tabular-nums">
                        {formatAmount(run.totals.payable)}
                      </td>
                      <td className="px-2 py-1 text-right tabular-nums">
                        {formatAmount(run.totals.employerContributions)}
                      </td>
                      <td className="px-2 py-1" />
                    </tr>
                  </tfoot>
                </table>
              </div>
            </section>
          ) : null}
        </>
      )}
    </div>
  );
}
