import { can, formatIban, isRole } from '@kantora/domain';
import { bankAccounts } from '@kantora/db';
import { EmptyState } from '@/components/ui';
import { getAppContext } from '@/lib/context';
import { appPool } from '@/lib/db';
import { fieldKeys } from '@/lib/field-keys';
import { loadAccounts } from '@/lib/ledger-data';
import { BankAccountActive, NewBankAccountForm } from './forms';

/**
 * Банкови сметки of the company (docs/phase4-plan.md step 3, ADR-0024). The IBAN is
 * decrypted only for this screen; statements come in the next steps.
 */
export default async function BankPage() {
  const ctx = await getAppContext();
  const role = ctx.office?.role;
  if (!ctx.office || !ctx.company) {
    return <EmptyState title="Изберете фирма" next="Смяна на фирма:" shortcut="Ctrl+Shift+K" />;
  }
  if (!isRole(role) || !can(role, 'accounting.view')) {
    return (
      <EmptyState
        title="Нямате достъп до счетоводството"
        next="Обърнете се към собственика на кантората."
      />
    );
  }
  const tenant = { userId: ctx.user.id, officeId: ctx.office.id, companyId: ctx.company.id };
  const [list, accounts] = await Promise.all([
    bankAccounts(appPool, tenant, fieldKeys()),
    loadAccounts(tenant),
  ]);
  const canEdit = can(role, 'company.edit');

  return (
    <div className="grid gap-6 lg:grid-cols-[1fr_20rem]">
      <section>
        <h1 className="mb-1 text-xl font-semibold">Банкови сметки — {ctx.company.name}</h1>
        <p className="mb-4 text-sm text-fg-muted">
          Всяка сметка се осчетоводява по своя сметка от сметкоплана. IBAN се пази криптиран. Вносът
          на извлечения следва.
        </p>
        {list.length === 0 ? (
          <EmptyState
            title="Няма въведени банкови сметки"
            next={
              canEdit ? 'Добавете първата от формата вдясно.' : 'Добавя ги главният счетоводител.'
            }
          />
        ) : (
          <table className="w-full border-collapse text-sm" aria-label="Банкови сметки">
            <thead>
              <tr className="border-b border-line-strong text-left text-xs text-fg-muted">
                <th className="px-2 py-1 font-normal">Наименование</th>
                <th className="px-2 py-1 font-normal">Банка</th>
                <th className="px-2 py-1 font-normal">IBAN</th>
                <th className="px-2 py-1 font-normal">Валута</th>
                <th className="px-2 py-1 font-normal">Сметка</th>
                <th className="px-2 py-1 font-normal">Състояние</th>
              </tr>
            </thead>
            <tbody>
              {list.map((b) => (
                <tr key={b.id} className="border-b border-line">
                  <td className="px-2 py-1">{b.name}</td>
                  <td className="px-2 py-1">{b.bankName || '—'}</td>
                  <td className="px-2 py-1 whitespace-nowrap tabular-nums">{formatIban(b.iban)}</td>
                  <td className="px-2 py-1">{b.currency}</td>
                  <td className="px-2 py-1">{b.accountLabel}</td>
                  <td className="px-2 py-1">
                    {canEdit ? (
                      <BankAccountActive id={b.id} active={b.isActive} />
                    ) : b.isActive ? (
                      'активна'
                    ) : (
                      'неактивна'
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
      {canEdit ? (
        <aside className="rounded border border-line p-4" aria-labelledby="new-bank-account">
          <h2 id="new-bank-account" className="mb-3 font-semibold">
            Нова банкова сметка
          </h2>
          <NewBankAccountForm
            accounts={accounts
              .filter((a) => a.isPostable && a.isActive)
              .map((a) => ({ id: a.id, label: `${a.code} ${a.name}` }))}
          />
        </aside>
      ) : null}
    </div>
  );
}
