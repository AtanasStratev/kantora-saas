import { NO_CHOICES } from '@kantora/domain';
import { vatReturnPackage } from '@kantora/db';
import Link from '@/components/Link';
import { EmptyState } from '@/components/ui';
import { getAppContext } from '@/lib/context';
import { appPool } from '@/lib/db';
import { periodLabel } from '@/lib/period';
import { VatReturnForm } from './VatReturnForm';
import { allowed } from '@/lib/allowed';

/**
 * Справка-декларация по ЗДДС for the month and the files for НАП (ППЗДДС приложение
 * № 12, ADR-0020). The cells come from the two ledgers; the user sets only the
 * coefficient (cell 33), cells 70 and 80–82 and the person submitting the data.
 */
export default async function VatReturnPage() {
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
  const pkg = await vatReturnPackage(appPool, tenant, ctx.period.id, NO_CHOICES, ctx.user.name);
  return (
    <div className="max-w-4xl">
      <p className="mb-2 text-sm">
        <Link className="text-accent underline" href="/vat">
          ← Документи по ДДС
        </Link>
      </p>
      <h1 className="mb-1 text-xl font-semibold">
        Справка-декларация по ЗДДС — {periodLabel(ctx.period)}
      </h1>
      <p className="mb-4 text-sm text-fg-muted">
        {ctx.company.name}
        {pkg.company.vatNumber ? ` · ${pkg.company.vatNumber}` : ''} · в {ctx.period.ledgerCurrency}{' '}
        (ЗВЕРБ, чл. 50) · клетките са по ППЗДДС, приложение № 12, от дневниците (
        {pkg.sales.records.length} в продажбите, {pkg.purchases.records.length} в покупките).
      </p>
      <VatReturnForm
        initial={{ cells: pkg.cells, problems: pkg.problems, notices: pkg.notices }}
        submitter={ctx.user.name}
      />
    </div>
  );
}
