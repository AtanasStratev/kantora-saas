import { can, isProtocol, isSettledKind, VAT_KIND_LABEL } from '@kantora/domain';
import Link from '@/components/Link';
import { ListView } from '@/components/list/ListView';
import { EmptyState } from '@/components/ui';
import { getAppContext } from '@/lib/context';
import { loadVat, type ListParams } from '@/lib/lists/load';
import { allowed } from '@/lib/allowed';

/**
 * Документи по ДДС за периода (по дата на данъчното събитие). Дневниците, справката-
 * декларацията и файловете за НАП идват с официалното описание на НАП (docs/phase3-plan.md).
 */
export default async function VatPage({ searchParams }: { searchParams: Promise<ListParams> }) {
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
  const sp = await searchParams;
  const list = await loadVat(tenant, ctx.company.name, ctx.period, sp);
  const canPost = can(role, 'accounting.post');

  return (
    <div className="max-w-6xl">
      <div className="mb-3 flex flex-wrap items-center gap-3">
        <h1 className="text-xl font-semibold">Документи по ДДС — {list.scope?.label}</h1>
        {canPost ? (
          <span className="ml-auto flex items-center gap-3">
            <Link
              href="/vat/protocol/new"
              className="rounded border border-line-strong px-3 py-1.5"
            >
              Нов протокол
            </Link>
            <Link
              href="/vat/new"
              className="rounded bg-accent px-3 py-1.5 font-medium text-accent-fg"
            >
              Нов документ
            </Link>
          </span>
        ) : null}
      </div>
      <nav aria-label="ДДС" className="mb-4 flex flex-wrap gap-x-4 gap-y-1 text-sm">
        {[
          ['/vat/ledger?book=sales', 'Дневник за продажбите'],
          ['/vat/ledger?book=purchases', 'Дневник за покупките'],
          ['/vat/return', 'Справка-декларация'],
          ['/vat/vies', 'VIES-декларация'],
          ['/vat/reconciliation', 'Равняване'],
          ['/vat/settings', 'Настройки на ДДС'],
        ].map(([href, label]) => (
          <Link key={href} href={href ?? ''} className="text-accent underline">
            {label}
          </Link>
        ))}
      </nav>
      <ListView
        list={list}
        params={sp}
        label="Документи по ДДС"
        what="документа"
        cells={{
          document: (d) => (
            <>
              {isProtocol(d.kind) || isSettledKind(d.kind) ? (
                <Link
                  className="text-accent underline"
                  href={`/vat/${isProtocol(d.kind) ? 'protocol' : 'document'}/${d.id}`}
                >
                  {VAT_KIND_LABEL[d.kind]} № {d.number}
                </Link>
              ) : (
                `${VAT_KIND_LABEL[d.kind]} № ${d.number}`
              )}
              {d.annulled ? (
                <span className="block text-xs text-negative">
                  {isProtocol(d.kind) ? 'анулиран' : 'извън дневника'}
                </span>
              ) : null}
            </>
          ),
          entry: (d) =>
            d.entry_id ? (
              <Link className="text-accent underline" href={`/journal/${d.entry_id}`}>
                {d.entry_number}
              </Link>
            ) : (
              '—'
            ),
        }}
        empty={
          <EmptyState
            title="Няма документи за периода"
            next={canPost ? 'Въведете документ с „Нов документ“.' : 'Счетоводителят ги въвежда.'}
          />
        }
      />
    </div>
  );
}
