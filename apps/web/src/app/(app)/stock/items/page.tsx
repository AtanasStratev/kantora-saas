import { can } from '@kantora/domain';
import { stockMethod, warehouses, withTenant } from '@kantora/db';
import Link from '@/components/Link';
import { ListView } from '@/components/list/ListView';
import { Badge, EmptyState } from '@/components/ui';
import { appPool } from '@/lib/db';
import { loadAccounts } from '@/lib/ledger-data';
import { loadStockItems, stockNomenclature, type ListParams } from '@/lib/lists/load';
import { StockTabs, stockScope } from '../common';
import { ItemForm, MethodForm, WarehouseForm } from '../forms';

/** Артикули и складове (ADR-0056): the method, the warehouses and the items. */
export default async function StockItemsPage({
  searchParams,
}: {
  searchParams: Promise<ListParams>;
}) {
  const s = await stockScope();
  if ('screen' in s) return s.screen;
  const sp = await searchParams;
  const [list, nomenclature] = await Promise.all([
    loadStockItems(s.tenant, s.ctx.company?.name ?? ''),
    stockNomenclature(s.tenant),
  ]);
  const items = list.rows;
  const { version } = nomenclature;
  const [data, accounts] = await Promise.all([
    withTenant(appPool, s.tenant, async (c) => {
      const nom = async (kind: string, codes?: string[]) =>
        version
          ? (
              await c.query<{ code: string; name: string }>(
                `SELECT code, name FROM app.saft_nomenclature
                 WHERE version = $1 AND kind = $2 AND ($3::text[] IS NULL OR code = ANY ($3))
                 ORDER BY code COLLATE "C"`,
                [version, kind, codes ?? null],
              )
            ).rows
          : [];
      return {
        method: await stockMethod(c),
        hasMovements:
          ((await c.query('SELECT 1 FROM app.stock_movement LIMIT 1')).rowCount ?? 0) > 0,
        warehouses: await warehouses(c),
        // The units the company already uses; the rest are typed (and checked) by code.
        uoms: await nom('uom', [
          ...new Set(['H87', 'KGM', 'LTR', 'MTR', ...items.map((i) => i.uom_code)]),
        ]),
      };
    }),
    loadAccounts(s.tenant),
  ]);
  const canPost = can(s.role, 'accounting.post');
  const canEdit = can(s.role, 'company.edit');
  const editing = items.find((i) => i.id === sp.edit);

  return (
    <section>
      <h1 className="mb-3 text-xl font-semibold">Склад — артикули и складове</h1>
      <StockTabs current="/stock/items" />
      <div className="grid gap-6 lg:grid-cols-[1fr_22rem]">
        <div>
          <h2 className="mb-2 font-semibold">Артикули</h2>
          <div className="mb-6">
            <ListView
              list={list}
              params={sp}
              label="Артикули"
              what="артикула"
              rowClass={(i) => (i.is_active ? '' : 'text-fg-muted')}
              cells={{
                name: (i) => (
                  <>
                    {i.name}
                    {i.product_group ? (
                      <span className="text-fg-muted"> · {i.product_group}</span>
                    ) : null}
                    {!i.is_active ? (
                      <span className="ml-1">
                        <Badge kind="locked">неактивен</Badge>
                      </span>
                    ) : null}
                  </>
                ),
              }}
              action={
                canPost
                  ? (i) => (
                      <Link className="text-accent underline" href={`/stock/items?edit=${i.id}`}>
                        Промени<span className="sr-only"> {i.code}</span>
                      </Link>
                    )
                  : undefined
              }
              empty={
                <EmptyState
                  title="Няма артикули"
                  next={canPost ? 'Добавете ги от формата вдясно или с внос от Excel.' : ''}
                />
              }
            />
          </div>

          <h2 className="mb-2 font-semibold">Складове</h2>
          {data.warehouses.length === 0 ? (
            <p className="mb-3 text-sm text-fg-muted">Няма складове.</p>
          ) : (
            <ul className="mb-3 text-sm">
              {data.warehouses.map((w) => (
                <li key={w.id}>
                  <span className="tabular-nums font-semibold">{w.code}</span> {w.name}
                  {!w.is_active ? ' (неактивен)' : ''}
                </li>
              ))}
            </ul>
          )}
          {canPost ? <WarehouseForm /> : null}

          <div className="mt-6 max-w-xl rounded border border-line p-4">
            {canEdit ? (
              <MethodForm current={data.method} fixed={data.hasMovements} />
            ) : (
              <p className="text-sm">
                Метод за оценка:{' '}
                {data.method === 'fifo'
                  ? 'FIFO'
                  : data.method === 'weighted_average'
                    ? 'средно претеглена стойност'
                    : 'не е избран'}
              </p>
            )}
          </div>
        </div>
        {canPost ? (
          <aside className="rounded border border-line p-4" aria-labelledby="item-form">
            <h2 id="item-form" className="mb-3 font-semibold">
              {editing ? `Артикул ${editing.code}` : 'Нов артикул'}
            </h2>
            <ItemForm
              initial={
                editing
                  ? {
                      id: editing.id,
                      code: editing.code,
                      name: editing.name,
                      inventoryType: editing.inventory_type,
                      uomCode: editing.uom_code,
                      commodityCode: editing.commodity_code,
                      productGroup: editing.product_group ?? '',
                      accountId: editing.account_id,
                      isActive: editing.is_active,
                    }
                  : null
              }
              inventoryTypes={nomenclature.types}
              uoms={data.uoms}
              accounts={accounts
                .filter((a) => a.isPostable && a.isActive)
                .map((a) => ({ id: a.id, label: `${a.code} ${a.name}` }))}
            />
          </aside>
        ) : null}
      </div>
    </section>
  );
}
