import { formatAmount } from '@kantora/domain';
import { payPreview, type ReportTenant } from '@kantora/db';
import { Button, ErrorText, inputClass } from '@/components/ui';
import { appPool } from '@/lib/db';
import { fieldKeys } from '@/lib/field-keys';

/**
 * Trial calculation of one month's pay for a labour contract (ADR-0046). A plain GET form:
 * the month and the contract go in the address, nothing is stored.
 */
export async function PayPreviewSection({
  tenant,
  employeeId,
  contractId,
  month,
  open,
}: {
  tenant: ReportTenant;
  employeeId: string;
  contractId: string;
  month: string;
  open: boolean;
}) {
  const [y, m] = month.split('-').map(Number);
  const r =
    open && y && m
      ? await payPreview(appPool, tenant, fieldKeys(), employeeId, contractId, y, m)
      : null;
  const id = `pp-${contractId.slice(0, 8)}`;
  return (
    <details open={open} className="mt-3">
      <summary className="cursor-pointer text-sm text-accent">
        Пробно изчисление на заплатата
      </summary>
      <form method="get" className="mt-2 flex items-end gap-2" aria-label="Пробно изчисление">
        <input type="hidden" name="contract" value={contractId} />
        <div className="flex flex-col gap-1">
          <label htmlFor={id} className="text-xs text-fg-muted">
            Месец
          </label>
          <input
            id={id}
            name="month"
            type="month"
            min="2026-01"
            defaultValue={month}
            className={inputClass}
          />
        </div>
        <Button type="submit" variant="secondary" inline>
          Изчисли
        </Button>
      </form>
      {r === null ? null : !r.ok ? (
        <div className="mt-2">
          <ErrorText>{r.error}</ErrorText>
        </div>
      ) : (
        <div className="mt-3">
          <p className="mb-2 text-sm text-fg-muted">
            Отработени {r.workedDays} от {r.workingDays} работни дни
            {r.absentDays.paid_leave ? `; платен отпуск ${r.absentDays.paid_leave}` : ''}
            {r.absentDays.sick_employer + r.absentDays.sick_noi
              ? `; болничен ${r.absentDays.sick_employer + r.absentDays.sick_noi} (${r.absentDays.sick_employer} за сметка на работодателя)`
              : ''}
            {r.absentDays.unpaid_own + r.absentDays.unpaid_employer
              ? `; неплатен отпуск ${r.absentDays.unpaid_own + r.absentDays.unpaid_employer}`
              : ''}
            . Минимален осигурителен доход {formatAmount(r.minInsurableIncome)} € (ред{' '}
            {r.activityRow}, група {r.group}). Нищо не се записва.
          </p>
          {r.result.warnings.map((w) => (
            <p key={w} role="note" className="mb-2 text-sm text-warning">
              {w}
            </p>
          ))}
          <table className="w-full border-collapse text-sm" aria-label="Изчисление на заплатата">
            <thead>
              <tr className="border-b border-line-strong text-left text-xs text-fg-muted">
                <th className="px-2 py-1 font-normal">Ред</th>
                <th className="px-2 py-1 text-right font-normal">Сума (€)</th>
                <th className="px-2 py-1 font-normal">Основание</th>
              </tr>
            </thead>
            <tbody>
              {r.result.lines.map((l) => {
                const strong = [
                  'gross',
                  'net',
                  'payable',
                  'employee_total',
                  'employer_total',
                ].includes(l.code);
                return (
                  <tr
                    key={l.code}
                    className={`border-b border-line align-top ${strong ? 'font-semibold' : ''}`}
                  >
                    <td className="px-2 py-1">{l.label}</td>
                    <td className="px-2 py-1 text-right tabular-nums">{formatAmount(l.amount)}</td>
                    <td className="px-2 py-1 text-xs text-fg-muted">{l.basis}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </details>
  );
}
