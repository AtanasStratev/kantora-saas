import {
  ASSET_KIND_LABEL,
  can,
  formatUsefulLife,
  TAX_START_LABEL,
  taxCategoryRoman,
} from '@kantora/domain';
import { assetGroups, assetSettings } from '@kantora/db';
import Link from '@/components/Link';
import { EmptyState } from '@/components/ui';
import { getAppContext } from '@/lib/context';
import { appPool } from '@/lib/db';
import { loadAccounts } from '@/lib/ledger-data';
import { AssetGroupForm, AssetPolicyForm } from './forms';
import { allowed } from '@/lib/allowed';

/** ДМА: настройки (ADR-0030). Asset groups with their accounts; the asset policy. */
export default async function AssetSettingsPage({
  searchParams,
}: {
  searchParams: Promise<{ edit?: string }>;
}) {
  const ctx = await getAppContext();
  const role = ctx.office?.role;
  if (!ctx.office || !ctx.company) {
    return <EmptyState title="Изберете фирма" next="Смяна на фирма:" shortcut="Ctrl+Shift+K" />;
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
  const [groups, policy, accounts] = await Promise.all([
    assetGroups(appPool, tenant),
    assetSettings(appPool, tenant),
    loadAccounts(tenant),
  ]);
  const canEdit = can(role, 'company.edit');
  const options = accounts
    .filter((a) => a.isPostable && a.isActive)
    .map((a) => ({ id: a.id, label: `${a.code} ${a.name}` }));
  const editId = (await searchParams).edit;
  const editing = canEdit ? groups.find((g) => g.id === editId) : undefined;
  const disposal = accounts.find((a) => a.id === policy.disposalAccountId);

  return (
    <div className="grid gap-6 lg:grid-cols-[1fr_22rem]">
      <section>
        <p className="mb-2 text-sm">
          <Link className="text-accent underline" href="/assets">
            ← Регистър на активите
          </Link>
        </p>
        <h1 className="mb-4 text-xl font-semibold">ДМА: настройки</h1>
        <h2 className="mb-2 font-semibold">Групи активи</h2>
        {groups.length === 0 ? (
          <EmptyState
            title="Няма групи активи"
            next={
              canEdit
                ? 'Добавете група и сметките ѝ от формата вдясно, например „Компютри“ с 204, 2414 и 603.'
                : 'Добавя ги главният счетоводител.'
            }
          />
        ) : (
          <table className="w-full border-collapse text-sm" aria-label="Групи активи">
            <thead>
              <tr className="border-b border-line-strong text-left text-xs text-fg-muted">
                <th className="px-2 py-1 font-normal">Група</th>
                <th className="px-2 py-1 font-normal">Актив</th>
                <th className="px-2 py-1 font-normal">Амортизация</th>
                <th className="px-2 py-1 font-normal">Разход</th>
                <th className="px-2 py-1 font-normal">Данъчна категория</th>
                <th className="px-2 py-1 font-normal">Полезен живот</th>
                <th className="px-2 py-1 font-normal" />
              </tr>
            </thead>
            <tbody>
              {groups.map((g) => (
                <tr
                  key={g.id}
                  className={`border-b border-line ${g.isActive ? '' : 'text-fg-muted'}`}
                  aria-current={g.id === editing?.id ? 'true' : undefined}
                >
                  <td className="px-2 py-1">
                    {g.name}
                    <span className="block text-xs text-fg-muted">
                      {ASSET_KIND_LABEL[g.kind]}
                      {g.isActive ? '' : ', неактивна'}
                    </span>
                  </td>
                  <td className="px-2 py-1">{g.assetAccountLabel}</td>
                  <td className="px-2 py-1">{g.depreciationAccountLabel}</td>
                  <td className="px-2 py-1">{g.expenseAccountLabel}</td>
                  <td className="px-2 py-1">
                    {g.taxCategory ? taxCategoryRoman(g.taxCategory) : 'без'}
                  </td>
                  <td className="px-2 py-1">
                    {g.usefulLifeMonths ? formatUsefulLife(g.usefulLifeMonths) : '—'}
                  </td>
                  <td className="px-2 py-1">
                    {canEdit ? (
                      <Link
                        href={`/assets/settings?edit=${g.id}`}
                        className="text-accent underline"
                        aria-label={`Промени група „${g.name}“`}
                      >
                        Промени
                      </Link>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <h2 className="mt-6 mb-2 font-semibold">Политика за активите</h2>
        <dl className="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1 text-sm">
          <dt className="text-fg-muted">Праг на същественост</dt>
          <dd>{policy.materialityThreshold?.replace('.', ',') ?? 'не е въведен'}</dd>
          <dt className="text-fg-muted">Данъчна амортизация</dt>
          <dd>{policy.taxStart ? TAX_START_LABEL[policy.taxStart] : 'не е избрано'}</dd>
          <dt className="text-fg-muted">Отписване</dt>
          <dd>{disposal ? `${disposal.code} ${disposal.name}` : 'не е избрана сметка'}</dd>
        </dl>
      </section>
      {canEdit ? (
        <aside className="flex flex-col gap-4">
          <section className="rounded border border-line p-4" aria-labelledby="group-form">
            <h2 id="group-form" className="mb-3 font-semibold">
              {editing ? `Промяна на „${editing.name}“` : 'Нова група'}
            </h2>
            <AssetGroupForm key={editing?.id ?? 'new'} accounts={options} group={editing} />
          </section>
          <section className="rounded border border-line p-4" aria-labelledby="policy-form">
            <h2 id="policy-form" className="mb-3 font-semibold">
              Политика за активите
            </h2>
            <AssetPolicyForm accounts={options} value={policy} />
          </section>
        </aside>
      ) : null}
    </div>
  );
}
