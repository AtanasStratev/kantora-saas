import { formatDate, subscriptionLabel } from '@kantora/domain';
import { subscriptionPayments, withTenant } from '@kantora/db';
import { SubscriptionPayments } from '@/components/SubscriptionPayments';
import { EmptyState } from '@/components/ui';
import { getAppContext } from '@/lib/context';
import { appPool } from '@/lib/db';
import { allowed } from '@/lib/allowed';

/** Абонамент (ADR-0072): the term and what was paid. Changed only by us, in the panel. */
export default async function SubscriptionPage() {
  const ctx = await getAppContext();
  const role = ctx.office?.role;
  if (!ctx.office || !ctx.subscription || !allowed(role, 'team.manage')) {
    return (
      <EmptyState
        title="Абонамента вижда собственикът на кантората"
        next="Обърнете се към него, ако срокът изтича."
      />
    );
  }
  const s = ctx.subscription;
  const payments = await withTenant(
    appPool,
    { userId: ctx.user.id, officeId: ctx.office.id },
    subscriptionPayments,
  );
  return (
    <div className="max-w-3xl">
      <h1 className="mb-3 text-xl font-semibold">Абонамент</h1>
      <dl className="mb-4 grid w-fit grid-cols-[auto_auto] gap-x-6 gap-y-1 text-sm">
        <dt className="text-fg-muted">Състояние</dt>
        <dd>{subscriptionLabel(s)}</dd>
        <dt className="text-fg-muted">Срок</dt>
        <dd>{s.until ? `до ${formatDate(s.until)} г. включително` : 'без срок'}</dd>
      </dl>
      <p className="mb-6 text-sm">
        Плаща се по банков път. Удължаваме срока, когато видим превода. След края на срока всичко
        работи още 14 дни. После кантората става само за четене: справките и експортът остават, и
        нищо не се изтрива.
      </p>
      <h2 className="mb-2 font-semibold">Плащания</h2>
      <SubscriptionPayments rows={payments} />
    </div>
  );
}
