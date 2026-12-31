import { can, formatAmount, PAYROLL_STATUS_LABEL } from '@kantora/domain';
import { equalisationPeople, taxEqualisation, taxEqualisations } from '@kantora/db';
import Decimal from 'decimal.js';
import Link from '@/components/Link';
import { Badge, Button, EmptyState, inputClass } from '@/components/ui';
import { getAppContext } from '@/lib/context';
import { appPool } from '@/lib/db';
import { fieldKeys } from '@/lib/field-keys';
import { todaySofia } from '@/lib/fx/rates';
import {
  ApproveEqualisationButton,
  CalculateEqualisationForm,
  DeleteEqualisationDraftButton,
  EqualisationInputForm,
} from './forms';
import { allowed } from '@/lib/allowed';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const when = (iso: string) =>
  new Intl.DateTimeFormat('bg-BG', {
    dateStyle: 'short',
    timeStyle: 'short',
    timeZone: 'Europe/Sofia',
  }).format(new Date(iso));
const money = (v: string) => formatAmount(v);

/**
 * Annual tax equalisation (ЗДДФЛ, чл. 49; ADR-0051): what each person gave → calculate →
 * approve; versions like the payroll register.
 */
export default async function EqualisationPage({
  searchParams,
}: {
  searchParams: Promise<{ year?: string; eq?: string; person?: string }>;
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
        next="Изравняването виждат само ТРЗ и собственикът на кантората."
      />
    );
  }
  // By default the year that was just closed: equalisation is done in January.
  const today = todaySofia();
  const fallback = Math.max(2026, Number(today.slice(0, 4)) - (today.slice(5, 7) === '12' ? 0 : 1));
  const year = /^\d{4}$/.test(q.year ?? '') && Number(q.year) >= 2026 ? Number(q.year) : fallback;
  const tenant = { userId: ctx.user.id, officeId: ctx.office.id, companyId: ctx.company.id };
  const keys = fieldKeys();
  const canEdit = can(role, 'payroll.edit');
  const [versions, people] = await Promise.all([
    taxEqualisations(appPool, tenant, year),
    equalisationPeople(appPool, tenant, keys, year),
  ]);
  const picked =
    versions.find((v) => v.id === q.eq && UUID.test(q.eq)) ??
    versions.find((v) => v.status === 'draft') ??
    versions.find((v) => v.status === 'approved') ??
    versions[0];
  const eq = picked ? await taxEqualisation(appPool, tenant, keys, picked.id) : null;
  const draft = versions.find((v) => v.status === 'draft');
  const approved = versions.find((v) => v.status === 'approved');
  const person = people.find((p) => p.employeeId === q.person);
  const label = (v: number) => `изравняването за ${year} г., версия ${v}`;
  const years = Array.from(
    { length: Math.max(1, Number(today.slice(0, 4)) - 2025) },
    (_, i) => 2026 + i,
  );

  return (
    <div className="max-w-6xl">
      <h1 className="mb-1 text-xl font-semibold">Годишно изравняване на данъка</h1>
      <p className="mb-3 text-sm text-fg-muted">
        До 31 януари работодателят по основния трудов договор към 31 декември изчислява данъка за
        годината и удържа или връща разликата (ЗДДФЛ, чл. 49).
      </p>
      <form method="get" className="mb-4 flex items-end gap-2" aria-label="Избор на година">
        <div className="flex flex-col gap-1">
          <label htmlFor="eq-year" className="text-xs text-fg-muted">
            Година
          </label>
          <select id="eq-year" name="year" defaultValue={year} className={inputClass}>
            {years.map((y) => (
              <option key={y} value={y}>
                {y}
              </option>
            ))}
          </select>
        </div>
        <Button type="submit" variant="secondary" inline>
          Покажи
        </Button>
      </form>

      <h2 className="mb-2 text-base font-semibold">Служители към 31.12.{year} г.</h2>
      {people.length === 0 ? (
        <p className="mb-6 text-sm text-fg-muted">
          Няма служители с трудов договор към 31 декември.
        </p>
      ) : (
        <ul className="mb-4 flex flex-wrap gap-2 text-sm" aria-label="Служители">
          {people.map((p) => {
            const filled = Object.entries(p.input).some(
              ([k, v]) => k !== 'documentsOn' && v !== '' && v !== false && v !== 0,
            );
            return (
              <li key={p.employeeId}>
                <Link
                  href={`/payroll/equalisation?year=${year}&person=${p.employeeId}${eq ? `&eq=${eq.id}` : ''}`}
                  aria-current={p.employeeId === person?.employeeId ? 'page' : undefined}
                  aria-label={`Данни: ${p.fullName}${filled ? ' (въведени)' : ''}`}
                  className={`inline-block rounded border px-2 py-1 ${p.employeeId === person?.employeeId ? 'border-line-strong bg-surface-selected' : 'border-line'}`}
                >
                  Данни: {p.fullName}
                  {filled ? ' (въведени)' : ''}
                </Link>
              </li>
            );
          })}
        </ul>
      )}
      {person ? (
        <section aria-label={`Данни от ${person.fullName}`}>
          <h3 className="mb-2 text-sm font-semibold">{person.fullName}</h3>
          <EqualisationInputForm
            key={person.employeeId}
            year={year}
            employeeId={person.employeeId}
            name={person.fullName}
            input={person.input}
            canEdit={canEdit}
          />
        </section>
      ) : null}

      <h2 className="mb-2 text-base font-semibold">Изравняване</h2>
      {canEdit ? (
        <CalculateEqualisationForm
          year={year}
          needsReason={!draft && approved !== undefined}
          hasDraft={draft !== undefined}
        />
      ) : null}
      {versions.length === 0 ? (
        <p className="text-sm text-fg-muted">
          Още няма изчислено изравняване. Влизат одобрените ведомости за годината; нужна е
          одобрената ведомост за декември.
        </p>
      ) : (
        <nav aria-label="Версии" className="mb-4 flex flex-wrap gap-2 text-sm">
          {versions.map((v) => (
            <Link
              key={v.id}
              href={`/payroll/equalisation?year=${year}&eq=${v.id}`}
              aria-current={v.id === eq?.id ? 'page' : undefined}
              className={`rounded border px-2 py-1 ${v.id === eq?.id ? 'border-line-strong bg-surface-selected' : 'border-line'}`}
            >
              Версия {v.version}: {PAYROLL_STATUS_LABEL[v.status]}
            </Link>
          ))}
        </nav>
      )}

      {eq ? (
        <section aria-label={`Изравняване, версия ${eq.version}`}>
          <div className="mb-2 flex flex-wrap items-center gap-3 text-sm">
            <Badge
              kind={
                eq.status === 'approved' ? 'posted' : eq.status === 'draft' ? 'draft' : 'reversed'
              }
            >
              {PAYROLL_STATUS_LABEL[eq.status]}
            </Badge>
            <span className="text-fg-muted">
              Изчислено {when(eq.calculatedAt)}
              {eq.approvedAt ? ` · одобрено ${when(eq.approvedAt)}` : ''}
              {eq.reason ? ` · ${eq.reason}` : ''}
              {eq.status === 'approved'
                ? eq.posted
                  ? ' · осчетоводено'
                  : ' · за осчетоводяване от счетоводител'
                : ''}
            </span>
            {eq.status === 'draft' && canEdit ? (
              <>
                <ApproveEqualisationButton id={eq.id} label={label(eq.version)} />
                <DeleteEqualisationDraftButton id={eq.id} year={year} />
              </>
            ) : null}
          </div>
          <table
            className="mb-4 w-full border-collapse text-sm"
            aria-label="Изравняване по служители"
          >
            <thead>
              <tr className="border-b border-line-strong text-left text-xs text-fg-muted">
                <th className="px-2 py-1 font-normal">Служител</th>
                <th className="px-2 py-1 text-right font-normal">Годишна основа</th>
                <th className="px-2 py-1 text-right font-normal">Облекчения</th>
                <th className="px-2 py-1 text-right font-normal">Годишен данък</th>
                <th className="px-2 py-1 text-right font-normal">Удържан</th>
                <th className="px-2 py-1 text-right font-normal">За удържане</th>
                <th className="px-2 py-1 text-right font-normal">За връщане</th>
              </tr>
            </thead>
            <tbody>
              {eq.lines.map((l) => {
                const diff = new Decimal(l.difference);
                return (
                  <tr key={l.employeeId} className="border-b border-line align-top">
                    <td className="px-2 py-1">
                      {l.employeeName}
                      {l.notes.map((n) => (
                        <p key={n} className="text-xs text-warning">
                          {n}
                        </p>
                      ))}
                    </td>
                    <td className="px-2 py-1 text-right tabular-nums">{money(l.annualBase)}</td>
                    <td className="px-2 py-1 text-right tabular-nums">{money(l.reliefs)}</td>
                    <td className="px-2 py-1 text-right tabular-nums">{money(l.annualTax)}</td>
                    <td className="px-2 py-1 text-right tabular-nums">{money(l.withheld)}</td>
                    <td className="px-2 py-1 text-right tabular-nums">
                      {diff.isPositive() ? money(diff.toFixed(2)) : '—'}
                    </td>
                    <td className="px-2 py-1 text-right tabular-nums">
                      {diff.isNegative() ? money(diff.abs().toFixed(2)) : '—'}
                    </td>
                  </tr>
                );
              })}
            </tbody>
            <tfoot>
              <tr className="border-t border-line-strong font-semibold">
                <td className="px-2 py-1">Общо</td>
                <td className="px-2 py-1 text-right tabular-nums">{money(eq.totals.annualBase)}</td>
                <td className="px-2 py-1" />
                <td className="px-2 py-1 text-right tabular-nums">{money(eq.totals.annualTax)}</td>
                <td className="px-2 py-1 text-right tabular-nums">{money(eq.totals.withheld)}</td>
                <td className="px-2 py-1 text-right tabular-nums">{money(eq.totals.withhold)}</td>
                <td className="px-2 py-1 text-right tabular-nums">{money(eq.totals.refund)}</td>
              </tr>
            </tfoot>
          </table>
          <details className="text-sm">
            <summary className="cursor-pointer">Изчисление по редове</summary>
            {eq.lines.map((l) => (
              <table
                key={l.employeeId}
                className="mt-3 w-full border-collapse"
                aria-label={`Изчисление: ${l.employeeName}`}
              >
                <caption className="text-left font-semibold">{l.employeeName}</caption>
                <tbody>
                  {l.lines.map((x) => (
                    <tr key={x.code} className="border-b border-line">
                      <td className="px-2 py-1">{x.label}</td>
                      <td className="px-2 py-1 text-right tabular-nums">{money(x.amount)}</td>
                      <td className="px-2 py-1 text-xs text-fg-muted">{x.basis}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ))}
          </details>
        </section>
      ) : null}
    </div>
  );
}
