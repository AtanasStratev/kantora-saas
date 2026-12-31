import { can, formatAmount, formatDate, formatUsefulLife, taxCategoryRoman } from '@kantora/domain';
import { assetGroups, fixedAssets } from '@kantora/db';
import Decimal from 'decimal.js';
import Link from '@/components/Link';
import { z } from 'zod';
import { EmptyState } from '@/components/ui';
import { getAppContext } from '@/lib/context';
import { appPool } from '@/lib/db';
import { allowed } from '@/lib/allowed';

/** ДМА: регистър на активите (ADR-0031), by group. */
export default async function AssetRegisterPage({
  searchParams,
}: {
  searchParams: Promise<{ group?: string }>;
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
  const sp = await searchParams;
  const groupId = z.uuid().safeParse(sp.group).success ? sp.group : undefined;
  const [groups, assets] = await Promise.all([
    assetGroups(appPool, tenant),
    fixedAssets(appPool, tenant, { groupId }),
  ]);
  const canPost = can(role, 'accounting.post');
  // Totals per currency: leva (acquired up to 2025) and euro are never added together.
  const totals = new Map<string, Decimal>();
  // Written-off assets are no longer in the books (ADR-0035).
  for (const a of assets.filter((x) => x.disposedOn === null)) {
    totals.set(a.currency, (totals.get(a.currency) ?? new Decimal(0)).plus(a.cost));
  }

  return (
    <section>
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <h1 className="text-xl font-semibold">Регистър на активите</h1>
        <span className="ml-auto flex items-center gap-3">
          <Link href="/assets/depreciation" className="text-accent underline">
            Начисляване
          </Link>
          <Link href="/assets/register-report" className="text-accent underline">
            Към дата и равняване
          </Link>
          <Link href="/assets/tax-year" className="text-accent underline">
            Данъчни амортизации
          </Link>
          <Link href="/assets/settings" className="text-accent underline">
            Настройки
          </Link>
          {canPost && groups.some((g) => g.isActive) ? (
            <Link href="/assets/import" className="text-accent underline">
              Внос на активи
            </Link>
          ) : null}
          {canPost && groups.some((g) => g.isActive) ? (
            <Link
              href="/assets/new"
              className="rounded bg-accent px-3 py-1.5 font-medium text-accent-fg"
            >
              Нов актив
            </Link>
          ) : null}
        </span>
      </div>
      {groups.length > 1 ? (
        <nav aria-label="Групи" className="mb-3 flex flex-wrap gap-2 text-sm">
          {[{ id: undefined, name: 'Всички' }, ...groups].map((g) => (
            <Link
              key={g.id ?? 'all'}
              href={g.id ? `/assets?group=${g.id}` : '/assets'}
              aria-current={g.id === groupId ? 'page' : undefined}
              className={`rounded border px-2 py-0.5 ${g.id === groupId ? 'border-accent font-semibold' : 'border-line'}`}
            >
              {g.name}
            </Link>
          ))}
        </nav>
      ) : null}
      {groups.length === 0 ? (
        <EmptyState
          title="Няма групи активи"
          next="Първо добавете група и сметките ѝ от „Настройки“."
        />
      ) : assets.length === 0 ? (
        <EmptyState
          title="Няма въведени активи"
          next={canPost ? 'Нов актив: бутонът горе вдясно.' : ''}
        />
      ) : (
        <table className="w-full border-collapse text-sm" aria-label="Регистър на активите">
          <thead>
            <tr className="border-b border-line-strong text-left text-xs text-fg-muted">
              <th className="px-2 py-1 font-normal">Инв. №</th>
              <th className="px-2 py-1 font-normal">Наименование</th>
              <th className="px-2 py-1 font-normal">Група</th>
              <th className="px-2 py-1 font-normal">Придобит</th>
              <th className="px-2 py-1 font-normal">В употреба от</th>
              <th className="px-2 py-1 text-right font-normal">Отчетна стойност</th>
              <th className="px-2 py-1 font-normal">Полезен живот</th>
              <th className="px-2 py-1 font-normal">Данъчна кат.</th>
            </tr>
          </thead>
          <tbody>
            {assets.map((a) => (
              <tr key={a.id} className="border-b border-line">
                <td className="px-2 py-1 tabular-nums">
                  {canPost ? (
                    <Link href={`/assets/${a.id}`} className="text-accent underline">
                      {a.inventoryNo}
                    </Link>
                  ) : (
                    a.inventoryNo
                  )}
                </td>
                <td className="px-2 py-1">
                  <Link href={`/assets/${a.id}/plan`} className="text-accent underline">
                    {a.name}
                  </Link>
                  {a.disposedOn ? (
                    <span className="ml-2 text-xs text-fg-muted">
                      отписан {formatDate(a.disposedOn)}
                    </span>
                  ) : null}
                </td>
                <td className="px-2 py-1">{a.groupName}</td>
                <td className="px-2 py-1 tabular-nums">{formatDate(a.acquisitionDate)}</td>
                <td className="px-2 py-1 tabular-nums">
                  {a.putInUseDate ? formatDate(a.putInUseDate) : 'не е в употреба'}
                </td>
                <td className="px-2 py-1 text-right tabular-nums">
                  {formatAmount(a.cost)} {a.currency}
                </td>
                <td className="px-2 py-1">{formatUsefulLife(a.usefulLifeMonths)}</td>
                <td className="px-2 py-1">
                  {a.taxCategory ? taxCategoryRoman(a.taxCategory) : 'без'}
                </td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            {[...totals].map(([currency, sum]) => (
              <tr key={currency} className="font-semibold">
                <td className="px-2 py-1" colSpan={5}>
                  Общо в {currency} (без отписаните)
                </td>
                <td className="px-2 py-1 text-right tabular-nums">
                  {formatAmount(sum.toFixed(2))} {currency}
                </td>
                <td colSpan={2} />
              </tr>
            ))}
          </tfoot>
        </table>
      )}
    </section>
  );
}
