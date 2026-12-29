import { can, isRole } from '@kantora/domain';
import Link from '@/components/Link';
import { EmptyState } from '@/components/ui';
import { pickDesk } from '@/lib/cash';
import { getAppContext } from '@/lib/context';
import { loadAccounts, loadCounterparties } from '@/lib/ledger-data';
import { CashOrderForm } from './CashOrderForm';

/** A new cash order (ADR-0025), keyboard first: Ctrl+Enter posts it. */
export default async function NewCashOrderPage({
  searchParams,
}: {
  searchParams: Promise<{ desk?: string; kind?: string }>;
}) {
  const ctx = await getAppContext();
  const role = ctx.office?.role;
  if (!ctx.office || !ctx.company || !ctx.period) {
    return (
      <EmptyState title="Изберете фирма и период" next="Смяна на фирма:" shortcut="Ctrl+Shift+K" />
    );
  }
  if (!isRole(role) || !can(role, 'accounting.post')) {
    return (
      <EmptyState
        title="Нямате право да осчетоводявате"
        next="Обърнете се към главния счетоводител."
      />
    );
  }
  const sp = await searchParams;
  const tenant = { userId: ctx.user.id, officeId: ctx.office.id, companyId: ctx.company.id };
  const [{ desks, desk }, accounts, counterparties] = await Promise.all([
    pickDesk(tenant, sp.desk),
    loadAccounts(tenant),
    loadCounterparties(tenant),
  ]);
  if (!desk) {
    return (
      <EmptyState title="Няма въведена каса" next="Касата се добавя от екрана „Каса“ (g n)." />
    );
  }
  const p = ctx.period;
  const mm = String(p.month).padStart(2, '0');
  const today = new Date().toISOString().slice(0, 10);
  const last = new Date(Date.UTC(p.year, p.month, 0)).toISOString().slice(0, 10);
  const defaultDate = today.startsWith(`${p.year}-${mm}`) ? today : last;
  return (
    <div className="max-w-3xl">
      <p className="mb-2 text-sm">
        <Link className="text-accent underline" href={`/cash?desk=${desk.id}`}>
          ← Каса
        </Link>
      </p>
      <h1 className="mb-1 text-xl font-semibold">Нов касов ордер</h1>
      <p className="mb-4 text-sm text-fg-muted">
        {ctx.company.name} · в {p.ledgerCurrency} · Ctrl+Enter осчетоводява. Номерът се дава при
        записа, поред и без пропуски.
      </p>
      <CashOrderForm
        desks={desks
          .filter((d) => d.isActive)
          .map((d) => ({
            id: d.id,
            label: `${d.name} (${d.accountLabel})`,
            accountId: d.accountId,
          }))}
        deskId={desk.id}
        kind={sp.kind === 'payment' ? 'payment' : 'receipt'}
        defaultDate={defaultDate}
        accounts={accounts
          .filter((a) => a.isPostable && a.isActive)
          .map((a) => ({ id: a.id, label: `${a.code} ${a.name}` }))}
        counterparties={counterparties
          .filter((c) => c.isActive)
          .map((c) => ({ id: c.id, label: c.eik ? `${c.name} (${c.eik})` : c.name }))}
      />
    </div>
  );
}
