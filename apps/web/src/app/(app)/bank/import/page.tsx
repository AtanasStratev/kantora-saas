import { can, isRole } from '@kantora/domain';
import { bankAccounts } from '@kantora/db';
import Link from '@/components/Link';
import { EmptyState } from '@/components/ui';
import { getAppContext } from '@/lib/context';
import { appPool } from '@/lib/db';
import { fieldKeys } from '@/lib/field-keys';
import { StatementImport } from './StatementImport';

/** Внос на банково извлечение от CSV или Excel със съпоставяне на колоните (ADR-0026). */
export default async function StatementImportPage({
  searchParams,
}: {
  searchParams: Promise<{ account?: string }>;
}) {
  const ctx = await getAppContext();
  const role = ctx.office?.role;
  if (!ctx.office || !ctx.company) {
    return <EmptyState title="Изберете фирма" next="Смяна на фирма:" shortcut="Ctrl+Shift+K" />;
  }
  if (!isRole(role) || !can(role, 'accounting.post')) {
    return (
      <EmptyState
        title="Нямате право да внасяте извлечения"
        next="Обърнете се към главния счетоводител."
      />
    );
  }
  const tenant = { userId: ctx.user.id, officeId: ctx.office.id, companyId: ctx.company.id };
  const accounts = (await bankAccounts(appPool, tenant, fieldKeys())).filter((a) => a.isActive);
  if (accounts.length === 0) {
    return (
      <EmptyState title="Няма банкова сметка" next="Сметките се добавят от екрана „Банка“ (g b)." />
    );
  }
  const wanted = (await searchParams).account;
  return (
    <div className="max-w-5xl">
      <p className="mb-2 text-sm">
        <Link className="text-accent underline" href="/bank">
          ← Банка
        </Link>
      </p>
      <h1 className="mb-1 text-xl font-semibold">Внос на банково извлечение</h1>
      <p className="mb-4 text-sm text-fg-muted">
        CSV или Excel от интернет банкирането. Изберете кои колони са датата, сумата и останалите.
        Съпоставянето се запомня за сметката. Първо „Преглед“: нищо не се записва до „Внеси“.
        Повторно внесени редове се пропускат. Извлечение CAMT.053 (.xml) не иска избор на колони и
        носи салдата на банката.
      </p>
      <StatementImport
        accounts={accounts.map((a) => ({
          id: a.id,
          label: `${a.name} · …${a.iban.slice(-4)} · ${a.currency}`,
        }))}
        accountId={accounts.some((a) => a.id === wanted) ? (wanted ?? '') : (accounts[0]?.id ?? '')}
      />
    </div>
  );
}
