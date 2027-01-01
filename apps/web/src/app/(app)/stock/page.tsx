import { can } from '@kantora/domain';
import { stockMethod, withTenant } from '@kantora/db';
import Link from '@/components/Link';
import { ListView } from '@/components/list/ListView';
import { Badge, EmptyState } from '@/components/ui';
import { appPool } from '@/lib/db';
import { loadStock, type ListParams } from '@/lib/lists/load';
import { StockTabs, stockScope } from './common';

/** Склад (ADR-0056): the movements of the month. */
export default async function StockPage({ searchParams }: { searchParams: Promise<ListParams> }) {
  const s = await stockScope();
  if ('screen' in s) return s.screen;
  if (!s.period) {
    return <EmptyState title="Изберете период" next="Смяна на период:" shortcut="Alt+P" />;
  }
  const sp = await searchParams;
  const [method, list] = await Promise.all([
    withTenant(appPool, s.tenant, stockMethod),
    loadStock(s.tenant, s.ctx.company?.name ?? '', s.period, sp),
  ]);
  const canPost = can(s.role, 'accounting.post');

  return (
    <section>
      <div className="mb-3 flex flex-wrap items-center gap-3">
        <h1 className="text-xl font-semibold">Склад — {list.scope?.label}</h1>
        {canPost && method && !s.period.locked ? (
          <Link
            href="/stock/new"
            className="ml-auto rounded bg-accent px-3 py-1.5 font-medium text-accent-fg"
          >
            Ново движение
          </Link>
        ) : null}
      </div>
      <StockTabs current="/stock" />
      {!method ? (
        <EmptyState
          title="Складът още не е започнат"
          next="Изберете метод за оценка, складове и артикули в „Артикули и складове“."
        />
      ) : (
        <ListView
          list={list}
          params={sp}
          label="Складови движения"
          what="движения"
          rowClass={(m) => (m.status === 'annulled' ? 'text-fg-muted' : '')}
          cells={{
            number: (m) => (
              <>
                <Link href={`/stock/movements/${m.id}`} className="text-accent underline">
                  {m.number}
                </Link>
                {m.status === 'annulled' ? (
                  <span className="ml-1">
                    <Badge kind="reversed">анулирано</Badge>
                  </span>
                ) : null}
              </>
            ),
          }}
          empty={
            <EmptyState
              title="Няма складови движения за месеца"
              next={canPost ? 'Ново движение: бутонът горе вдясно.' : ''}
            />
          }
        />
      )}
      <p className="mt-3 text-xs text-fg-muted">
        Стойностите в {s.period.ledgerCurrency}. „—“ в колона „Статия“: движението само отразява
        наличността (например покупка, осчетоводена от дневника за покупки).
      </p>
    </section>
  );
}
