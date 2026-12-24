import { formatAmount, formatDate } from '@kantora/domain';
import { civilPayments, civilPayPreview, type Contract, type ReportTenant } from '@kantora/db';
import { Button, ErrorText, inputClass } from '@/components/ui';
import { appPool } from '@/lib/db';
import { fieldKeys } from '@/lib/field-keys';
import { DeleteCivilPaymentButton, NewCivilPaymentForm } from '../civil-forms';

/** Payments under one civil contract (ADR-0048). */
export async function CivilPaymentsSection({
  tenant,
  contract: k,
  canEdit,
}: {
  tenant: ReportTenant;
  contract: Contract;
  canEdit: boolean;
}) {
  const list = await civilPayments(appPool, tenant, fieldKeys(), [k.id]);
  return (
    <details className="mt-3">
      <summary className="cursor-pointer text-sm text-accent">Плащания ({list.length})</summary>
      <div className="mt-2 grid gap-4 md:grid-cols-[1fr_16rem]">
        {list.length === 0 ? (
          <p className="text-sm text-fg-muted">Няма въведени плащания.</p>
        ) : (
          <table className="w-full border-collapse text-sm" aria-label="Плащания">
            <thead>
              <tr className="border-b border-line-strong text-left text-xs text-fg-muted">
                <th className="px-2 py-1 font-normal">Дата</th>
                <th className="px-2 py-1 text-right font-normal">Сума (€)</th>
                <th className="px-2 py-1 font-normal">Деклариран от лицето</th>
                <th className="px-2 py-1 font-normal">Документ</th>
                {canEdit ? <th className="px-2 py-1 font-normal">Действие</th> : null}
              </tr>
            </thead>
            <tbody>
              {list.map((x) => {
                const notes = [
                  x.insuredElsewhere
                    ? `осигурен другаде${x.otherInsurableIncome ? ` (${formatAmount(x.otherInsurableIncome)} €)` : ''}`
                    : '',
                  x.selfInsuredDeclared ? 'самоосигуряващ се' : '',
                  x.withholdQ4 ? 'удържане през IV трим.' : '',
                ].filter(Boolean);
                return (
                  <tr key={x.id} className="border-b border-line align-top">
                    <td className="px-2 py-1 whitespace-nowrap">{formatDate(x.paidOn)}</td>
                    <td className="px-2 py-1 text-right tabular-nums">{formatAmount(x.amount)}</td>
                    <td className="px-2 py-1">{notes.join('; ') || '—'}</td>
                    <td className="px-2 py-1">{x.documentNo || '—'}</td>
                    {canEdit ? (
                      <td className="px-2 py-1">
                        <DeleteCivilPaymentButton
                          id={x.id}
                          label={`плащане от ${formatDate(x.paidOn)} за ${formatAmount(x.amount)} €`}
                        />
                      </td>
                    ) : null}
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
        {canEdit ? <NewCivilPaymentForm contractId={k.id} /> : null}
      </div>
    </details>
  );
}

/**
 * The month's calculation for all civil contracts of the person: the payments of the month
 * of payment together (КСО, чл. 7, ал. 6). A plain GET form; nothing is stored.
 */
export async function CivilPreviewSection({
  tenant,
  employeeId,
  month,
  open,
}: {
  tenant: ReportTenant;
  employeeId: string;
  month: string;
  open: boolean;
}) {
  const [y, m] = month.split('-').map(Number);
  const r =
    open && y && m ? await civilPayPreview(appPool, tenant, fieldKeys(), employeeId, y, m) : null;
  return (
    <details open={open} className="mb-6 rounded border border-line p-3">
      <summary className="cursor-pointer text-sm text-accent">
        Изчисление по граждански договори за месец
      </summary>
      <form
        method="get"
        className="mt-2 flex items-end gap-2"
        aria-label="Изчисление по граждански договори"
      >
        <input type="hidden" name="civil" value="1" />
        <div className="flex flex-col gap-1">
          <label htmlFor="civil-month" className="text-xs text-fg-muted">
            Месец на плащане
          </label>
          <input
            id="civil-month"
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
            Плащания през месеца:{' '}
            {r.payments
              .map(
                (x) =>
                  `${formatDate(x.paidOn)} по ГД № ${x.contractNumber} — ${formatAmount(x.amount)} €${x.withholdsTax ? '' : ' (без удържане на данък)'}`,
              )
              .join('; ')}
            . Осигуровките се дължат за месеца на плащането. Нищо не се записва.
          </p>
          <table
            className="w-full border-collapse text-sm"
            aria-label="Изчисление по граждански договори"
          >
            <thead>
              <tr className="border-b border-line-strong text-left text-xs text-fg-muted">
                <th className="px-2 py-1 font-normal">Ред</th>
                <th className="px-2 py-1 text-right font-normal">Сума (€)</th>
                <th className="px-2 py-1 font-normal">Основание</th>
              </tr>
            </thead>
            <tbody>
              {r.result.lines.map((l) => {
                const strong = ['gross', 'net', 'employee_total', 'employer_total'].includes(
                  l.code,
                );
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
