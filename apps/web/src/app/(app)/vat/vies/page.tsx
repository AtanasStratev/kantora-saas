import { can, formatAmount } from '@kantora/domain';
import { viesPackage } from '@kantora/db';
import Link from '@/components/Link';
import { EmptyState } from '@/components/ui';
import { getAppContext } from '@/lib/context';
import { appPool } from '@/lib/db';
import { periodLabel } from '@/lib/period';
import { ViesForm } from './ViesForm';
import { allowed } from '@/lib/allowed';

/**
 * VIES-декларация for the month (ППЗДДС чл. 117, приложение № 15; ADR-0021): one row per
 * foreign VAT number from the sales ledger, and VIES.TXT. The ЕГН/ЛНЧ of the person
 * submitting is typed at each export and never stored.
 */
export default async function ViesPage() {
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
  const pkg = await viesPackage(appPool, tenant, ctx.period.id);
  const { vies } = pkg;
  return (
    <div className="max-w-4xl">
      <p className="mb-2 text-sm">
        <Link className="text-accent underline" href="/vat">
          ← Документи по ДДС
        </Link>
      </p>
      <h1 className="mb-1 text-xl font-semibold">VIES-декларация — {periodLabel(ctx.period)}</h1>
      <p className="mb-4 text-sm text-fg-muted">
        {ctx.company.name}
        {pkg.company.vatNumber ? ` · ${pkg.company.vatNumber}` : ''} · в {ctx.period.ledgerCurrency}{' '}
        (ЗВЕРБ, чл. 50) · от дневника за продажбите: ВОД (кол. 02-15), тристранни (02-25) и услуги
        по чл. 21, ал. 2 (02-17), по един ред за всеки ДДС номер (ППЗДДС, чл. 118, ал. 3).
      </p>
      {vies.rows.length === 0 && vies.problems.length === 0 ? (
        <EmptyState
          title="За месеца няма доставки за VIES"
          next="VIES-декларация не се подава (ППЗДДС, чл. 117, ал. 5)."
        />
      ) : (
        <table
          className="mb-6 w-full border-collapse text-sm"
          aria-label="Раздел В на VIES-декларацията"
        >
          <thead>
            <tr className="border-b border-line-strong text-left text-xs text-fg-muted align-bottom">
              <th className="px-2 py-1 text-right font-normal">№</th>
              <th className="px-2 py-1 font-normal">ДДС номер</th>
              <th className="px-2 py-1 font-normal">Контрагент</th>
              <th className="px-2 py-1 text-right font-normal">к3 ВОД на стоки</th>
              <th className="px-2 py-1 text-right font-normal">к4 Тристранни</th>
              <th className="px-2 py-1 text-right font-normal">к5 Услуги по чл. 21, ал. 2</th>
            </tr>
          </thead>
          <tbody>
            {vies.rows.map((r) => (
              <tr key={r.vatNumber} className="border-b border-line">
                <td className="px-2 py-1 text-right tabular-nums">{r.line}</td>
                <td className="px-2 py-1 tabular-nums">{r.vatNumber}</td>
                <td className="px-2 py-1">{r.name}</td>
                <td className="px-2 py-1 text-right tabular-nums">{formatAmount(r.goods)}</td>
                <td className="px-2 py-1 text-right tabular-nums">{formatAmount(r.triangular)}</td>
                <td className="px-2 py-1 text-right tabular-nums">{formatAmount(r.services)}</td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr className="border-t-2 border-line-strong font-semibold">
              <td colSpan={3} className="px-2 py-1">
                Данъчна основа общо (к3 + к4 + к5)
              </td>
              <td
                colSpan={3}
                className="px-2 py-1 text-right tabular-nums"
                data-testid="vies-total"
              >
                {formatAmount(vies.total)}
              </td>
            </tr>
          </tfoot>
        </table>
      )}
      <ViesForm
        settings={pkg.settings}
        canEdit={can(role, 'company.edit')}
        problems={pkg.problems}
        hasRows={vies.rows.length > 0}
      />
    </div>
  );
}
