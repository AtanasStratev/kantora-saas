import { can, isRole } from '@kantora/domain';
import { lastAuditCheck, withTenant } from '@kantora/db';
import { EmptyState } from '@/components/ui';
import { getAppContext } from '@/lib/context';
import { appPool } from '@/lib/db';
import { periodLabel } from '@/lib/period';
import { AuditCheckAlert } from './audit/AuditCheckStatus';

export default async function HomePage() {
  const ctx = await getAppContext();
  const role = ctx.office?.role;
  // The owner learns of a changed audit log here, without opening it (ADR-0067).
  const check =
    ctx.office && isRole(role) && can(role, 'audit.view')
      ? await withTenant(appPool, { userId: ctx.user.id, officeId: ctx.office.id }, lastAuditCheck)
      : null;
  return (
    <>
      {check && check.result !== 'ok' ? <AuditCheckAlert check={check} link /> : null}
      <Home ctx={ctx} />
    </>
  );
}

function Home({ ctx }: { ctx: Awaited<ReturnType<typeof getAppContext>> }) {
  const role = ctx.office?.role;
  if (ctx.companies.length === 0 && !(isRole(role) && can(role, 'company.create'))) {
    return (
      <EmptyState
        title="Още нямате достъп до фирми"
        next="Собственикът на кантората дава достъп от страницата „Екип“. Помолете го да ви добави."
      />
    );
  }
  if (ctx.companies.length === 0) {
    return (
      <EmptyState
        title="В кантората още няма фирми"
        next="Създайте първата фирма-клиент от страницата „Фирми“"
        shortcut="g f"
      />
    );
  }
  if (!ctx.company) {
    return (
      <EmptyState
        title="Изберете фирма, с която да работите"
        next="Търсене по име или ЕИК, на кирилица или латиница:"
        shortcut="Ctrl+Shift+K"
      />
    );
  }
  return (
    <div>
      <h1 className="mb-1 text-xl font-semibold">{ctx.company.name}</h1>
      <p className="mb-6 text-sm text-fg-muted">
        {ctx.company.eik ? `ЕИК ${ctx.company.eik} · ` : ''}
        {ctx.period ? `период ${periodLabel(ctx.period)}, ${ctx.period.ledgerCurrency}` : ''}
      </p>
      <EmptyState
        title="Счетоводните модули идват във Фаза 2"
        next="Засега: смяна на фирма, период и тема. Всички клавиши:"
        shortcut="?"
      />
    </div>
  );
}
