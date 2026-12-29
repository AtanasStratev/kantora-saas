import { can } from '@kantora/domain';
import { saftVersionOn, stockItems, stockMethod, warehouses, withTenant } from '@kantora/db';
import Link from '@/components/Link';
import { Badge, EmptyState } from '@/components/ui';
import { appPool } from '@/lib/db';
import { loadAccounts } from '@/lib/ledger-data';
import { StockTabs, stockScope } from '../common';
import { ItemForm, MethodForm, WarehouseForm } from '../forms';

/** Артикули и складове (ADR-0056): the method, the warehouses and the items. */
export default async function StockItemsPage({
  searchParams,
}: {
  searchParams: Promise<{ edit?: string }>;
}) {
  const s = await stockScope();
  if ('screen' in s) return s.screen;
  const edit = (await searchParams).edit;
  const [data, accounts] = await Promise.all([
    withTenant(appPool, s.tenant, async (c) => {
      const today = new Date().toISOString().slice(0, 10);
      const latest = await c.query<{ version: string }>(
        'SELECT version FROM app.saft_nomenclature_set ORDER BY valid_from DESC LIMIT 1',
      );
      const version = (await saftVersionOn(c, today)) ?? latest.rows[0]?.version ?? null;
      const items = await stockItems(c);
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
        items,
        inventoryTypes: await nom('inventory_type'),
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
  const editing = edit ? data.items.find((i) => i.id === edit) : undefined;
  const typeName = new Map(data.inventoryTypes.map((t) => [t.code, t.name]));

  return (
    <section>
      <h1 className="mb-3 text-xl font-semibold">Склад — артикули и складове</h1>
      <StockTabs current="/stock/items" />
      <div className="grid gap-6 lg:grid-cols-[1fr_22rem]">
        <div>
          <h2 className="mb-2 font-semibold">Артикули</h2>
          {data.items.length === 0 ? (
            <EmptyState
              title="Няма артикули"
              next={canPost ? 'Добавете ги от формата вдясно или с внос от Excel.' : ''}
            />
          ) : (
            <table className="mb-6 w-full border-collapse text-sm" aria-label="Артикули">
              <thead>
                <tr className="border-b border-line-strong text-left text-xs text-fg-muted">
                  <th className="px-2 py-1 font-normal">Код</th>
                  <th className="px-2 py-1 font-normal">Наименование</th>
                  <th className="px-2 py-1 font-normal">Вид</th>
                  <th className="px-2 py-1 font-normal">Мярка</th>
                  <th className="px-2 py-1 font-normal">КН</th>
                  <th className="px-2 py-1 font-normal">Сметка</th>
                  <th className="px-2 py-1 font-normal" />
                </tr>
              </thead>
              <tbody>
                {data.items.map((i) => (
                  <tr
                    key={i.id}
                    className={`border-b border-line ${i.is_active ? '' : 'text-fg-muted'}`}
                  >
                    <td className="px-2 py-1 tabular-nums">{i.code}</td>
                    <td className="px-2 py-1">
                      {i.name}
                      {i.product_group ? (
                        <span className="text-fg-muted"> · {i.product_group}</span>
                      ) : null}
                      {!i.is_active ? (
                        <span className="ml-1">
                          <Badge kind="locked">неактивен</Badge>
                        </span>
                      ) : null}
                    </td>
                    <td className="px-2 py-1">
                      {typeName.get(i.inventory_type) ?? i.inventory_type}
                    </td>
                    <td className="px-2 py-1">{i.uom_code}</td>
                    <td className="px-2 py-1 tabular-nums">{i.commodity_code}</td>
                    <td className="px-2 py-1 tabular-nums">{i.account_code}</td>
                    <td className="px-2 py-1">
                      {canPost ? (
                        <Link className="text-accent underline" href={`/stock/items?edit=${i.id}`}>
                          Промени<span className="sr-only"> {i.code}</span>
                        </Link>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}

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
              inventoryTypes={data.inventoryTypes}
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
