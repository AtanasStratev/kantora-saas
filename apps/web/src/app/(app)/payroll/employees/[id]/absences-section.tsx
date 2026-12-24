import { ABSENCE_LABEL, formatDate } from '@kantora/domain';
import { absences, leaveSummary, type Contract, type ReportTenant } from '@kantora/db';
import { appPool } from '@/lib/db';
import { todaySofia } from '@/lib/fx/rates';
import {
  AnnualLeaveForm,
  DeleteAbsenceButton,
  EntitlementForm,
  NewAbsenceForm,
} from '../absence-forms';

/** Leave and sick days of a labour contract and the leave balance (ADR-0047). */
export async function AbsencesSection({
  tenant,
  contract: k,
  canEdit,
}: {
  tenant: ReportTenant;
  contract: Contract;
  canEdit: boolean;
}) {
  const list = await absences(appPool, tenant, k.id);
  const end = [k.endDate, k.terminatedOn].filter((x): x is string => x !== null).sort()[0] ?? null;
  const summary = await leaveSummary(
    appPool,
    tenant,
    { id: k.id, startDate: k.startDate, endDate: end, annualLeaveDays: k.annualLeaveDays },
    todaySofia(),
  );
  return (
    <details className="mt-3">
      <summary className="cursor-pointer text-sm text-accent">
        Отпуски и болнични ({list.length})
      </summary>
      <div className="mt-2 grid gap-4 md:grid-cols-[1fr_16rem]">
        <div>
          {list.length === 0 ? (
            <p className="text-sm text-fg-muted">Няма въведени отсъствия.</p>
          ) : (
            <table className="w-full border-collapse text-sm" aria-label="Отсъствия">
              <thead>
                <tr className="border-b border-line-strong text-left text-xs text-fg-muted">
                  <th className="px-2 py-1 font-normal">Вид</th>
                  <th className="px-2 py-1 font-normal">От</th>
                  <th className="px-2 py-1 font-normal">До</th>
                  <th className="px-2 py-1 font-normal">Документ</th>
                  {canEdit ? <th className="px-2 py-1 font-normal">Действие</th> : null}
                </tr>
              </thead>
              <tbody>
                {list.map((a) => {
                  const label = `${ABSENCE_LABEL[a.kind]} от ${formatDate(a.from)} до ${formatDate(a.to)}`;
                  return (
                    <tr key={a.id} className="border-b border-line align-top">
                      <td className="px-2 py-1">
                        {ABSENCE_LABEL[a.kind]}
                        {a.continuesPrevious ? ' (продължение)' : ''}
                      </td>
                      <td className="px-2 py-1 whitespace-nowrap">{formatDate(a.from)}</td>
                      <td className="px-2 py-1 whitespace-nowrap">{formatDate(a.to)}</td>
                      <td className="px-2 py-1">{a.documentNo || '—'}</td>
                      {canEdit ? (
                        <td className="px-2 py-1">
                          <DeleteAbsenceButton id={a.id} label={label} />
                        </td>
                      ) : null}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}

          <h4 className="mt-4 mb-1 text-sm font-medium">Платен годишен отпуск по години</h4>
          {!summary.ok ? (
            <p className="text-sm text-negative">{summary.error}</p>
          ) : (
            <>
              <table className="w-full border-collapse text-sm" aria-label="Остатък от отпуска">
                <thead>
                  <tr className="border-b border-line-strong text-left text-xs text-fg-muted">
                    <th className="px-2 py-1 font-normal">Година</th>
                    <th className="px-2 py-1 text-right font-normal">Полагаем</th>
                    <th className="px-2 py-1 text-right font-normal">Ползван</th>
                    <th className="px-2 py-1 text-right font-normal">Остатък</th>
                    <th className="px-2 py-1 font-normal">Погасява се след</th>
                    <th className="px-2 py-1 font-normal">Основание</th>
                  </tr>
                </thead>
                <tbody>
                  {summary.years.map((y) => (
                    <tr key={y.year} className="border-b border-line">
                      <td className="px-2 py-1">{y.year}</td>
                      <td className="px-2 py-1 text-right tabular-nums">{y.entitled}</td>
                      <td className="px-2 py-1 text-right tabular-nums">{y.used}</td>
                      <td className="px-2 py-1 text-right tabular-nums">{y.remaining}</td>
                      <td className="px-2 py-1 whitespace-nowrap">
                        {formatDate(y.lapsesAfter)}
                        {y.lapsed ? ' (погасен, КТ, чл. 176а)' : ''}
                      </td>
                      <td className="px-2 py-1">{y.basis}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {summary.overdrawn > 0 ? (
                <p className="mt-1 text-sm text-negative">
                  Ползвани са {summary.overdrawn} дни повече от полагаемите.
                </p>
              ) : null}
              {summary.unpaidByYear
                .filter((u) => u.beyondService > 0)
                .map((u) => (
                  <p key={u.year} className="mt-1 text-sm">
                    {u.year} г.: {u.days} дни неплатен отпуск; {u.beyondService} от тях не се
                    признават за стаж (КТ, чл. 160, ал. 3).
                  </p>
                ))}
            </>
          )}
        </div>
        {canEdit && !k.terminatedOn ? (
          <div className="flex flex-col gap-4">
            <NewAbsenceForm contractId={k.id} />
            <AnnualLeaveForm contractId={k.id} value={k.annualLeaveDays} />
            <details>
              <summary className="cursor-pointer text-sm text-accent">
                Полагаем отпуск за година
              </summary>
              <div className="mt-2">
                <EntitlementForm contractId={k.id} />
              </div>
            </details>
          </div>
        ) : null}
      </div>
    </details>
  );
}
