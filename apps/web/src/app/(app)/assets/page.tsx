import { can, formatDate } from '@kantora/domain';
import { assetGroups } from '@kantora/db';
import Link from '@/components/Link';
import { ListView } from '@/components/list/ListView';
import { EmptyState } from '@/components/ui';
import { getAppContext } from '@/lib/context';
import { appPool } from '@/lib/db';
import { loadAssets, type ListParams } from '@/lib/lists/load';
import { allowed } from '@/lib/allowed';

/** ДМА: регистър на активите (ADR-0031), by group. */
export default async function AssetRegisterPage({
  searchParams,
}: {
  searchParams: Promise<ListParams>;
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
  const [groups, list] = await Promise.all([
    assetGroups(appPool, tenant),
    loadAssets(tenant, ctx.company.name, sp),
  ]);
  const groupId = list.keep.group;
  const canPost = can(role, 'accounting.post');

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
      ) : (
        <ListView
          list={list}
          params={sp}
          label="Регистър на активите"
          what="актива"
          cells={{
            no: canPost
              ? (a) => (
                  <Link href={`/assets/${a.id}`} className="text-accent underline">
                    {a.inventoryNo}
                  </Link>
                )
              : undefined,
            name: (a) => (
              <>
                <Link href={`/assets/${a.id}/plan`} className="text-accent underline">
                  {a.name}
                </Link>
                {a.disposedOn ? (
                  <span className="ml-2 text-xs text-fg-muted">
                    отписан {formatDate(a.disposedOn)}
                  </span>
                ) : null}
              </>
            ),
          }}
          empty={
            <EmptyState
              title="Няма въведени активи"
              next={canPost ? 'Нов актив: бутонът горе вдясно.' : ''}
            />
          }
        />
      )}
    </section>
  );
}
