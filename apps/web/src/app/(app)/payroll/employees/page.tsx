import { can, PERSON_ID_LABEL } from '@kantora/domain';
import { employees, payrollSetting } from '@kantora/db';
import Link from '@/components/Link';
import { EmptyState } from '@/components/ui';
import { getAppContext } from '@/lib/context';
import { appPool } from '@/lib/db';
import { fieldKeys } from '@/lib/field-keys';
import { NewEmployeeForm, PayrollSettingsForm } from './forms';
import { allowed } from '@/lib/allowed';

/**
 * Служители of the company (docs/phase7-plan.md step 2, ADR-0044): owner and payroll only.
 * The list shows only the last 4 digits of the ЕГН/ЛНЧ.
 */
export default async function EmployeesPage() {
  const ctx = await getAppContext();
  const role = ctx.office?.role;
  if (!ctx.office || !ctx.company) {
    return <EmptyState title="Изберете фирма" next="Смяна на фирма:" shortcut="Ctrl+Shift+K" />;
  }
  if (!allowed(role, 'payroll.view')) {
    return (
      <EmptyState
        title="Нямате достъп до ТРЗ"
        next="Данните за служителите виждат само ТРЗ и собственикът на кантората."
      />
    );
  }
  const tenant = { userId: ctx.user.id, officeId: ctx.office.id, companyId: ctx.company.id };
  const list = await employees(appPool, tenant, fieldKeys());
  const setting = await payrollSetting(appPool, tenant);
  const canEdit = can(role, 'payroll.edit');

  return (
    <div className="grid gap-6 lg:grid-cols-[1fr_20rem]">
      <section>
        <h1 className="mb-1 text-xl font-semibold">Служители — {ctx.company.name}</h1>
        <p className="mb-4 text-sm text-fg-muted">
          ЕГН, адресът, IBAN и заплатите се пазят криптирани. Виждат ги само ТРЗ и собственикът.
        </p>
        {list.length === 0 ? (
          <EmptyState
            title="Няма въведени служители"
            next={canEdit ? 'Добавете първия от формата вдясно.' : 'Добавя ги ТРЗ.'}
          />
        ) : (
          <table className="w-full border-collapse text-sm" aria-label="Служители">
            <thead>
              <tr className="border-b border-line-strong text-left text-xs text-fg-muted">
                <th className="px-2 py-1 font-normal">Име</th>
                <th className="px-2 py-1 font-normal">ЕГН / ЛНЧ</th>
                <th className="px-2 py-1 text-right font-normal">Действащи договори</th>
                <th className="px-2 py-1 font-normal">Състояние</th>
              </tr>
            </thead>
            <tbody>
              {list.map((e) => (
                <tr key={e.id} className="border-b border-line">
                  <td className="px-2 py-1">
                    <Link href={`/payroll/employees/${e.id}`} className="text-accent underline">
                      {e.fullName}
                    </Link>
                  </td>
                  <td className="px-2 py-1 whitespace-nowrap tabular-nums">
                    {PERSON_ID_LABEL[e.idKind]} …{e.personIdLast4}
                  </td>
                  <td className="px-2 py-1 text-right tabular-nums">{e.activeContracts}</td>
                  <td className="px-2 py-1">
                    {!e.isActive
                      ? 'неактивен'
                      : e.activeContracts === 0
                        ? 'без действащ договор'
                        : 'активен'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
      {canEdit ? (
        <aside className="flex flex-col gap-6">
          <section aria-labelledby="new-employee">
            <h2 id="new-employee" className="mb-3 font-semibold">
              Нов служител
            </h2>
            <NewEmployeeForm />
          </section>
          <section aria-labelledby="payroll-settings">
            <h2 id="payroll-settings" className="mb-3 font-semibold">
              Настройки за ТРЗ на фирмата
            </h2>
            <PayrollSettingsForm value={setting} />
          </section>
        </aside>
      ) : null}
    </div>
  );
}
