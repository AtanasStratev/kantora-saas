import { stockItems, stockMethod, warehouses, withTenant } from '@kantora/db';
import Link from '@/components/Link';
import { EmptyState } from '@/components/ui';
import { appPool } from '@/lib/db';
import { loadAccounts, loadCounterparties } from '@/lib/ledger-data';
import { monthRange, stockScope } from '../common';
import { MovementForm } from './MovementForm';
import { allowed } from '@/lib/allowed';

/** A new stock movement (ADR-0056). */
export default async function NewStockMovementPage() {
  const s = await stockScope();
  if ('screen' in s) return s.screen;
  if (!s.period) {
    return <EmptyState title="Изберете период" next="Смяна на период:" shortcut="Alt+P" />;
  }
  if (!allowed(s.role, 'accounting.post')) {
    return (
      <EmptyState
        title="Нямате право да осчетоводявате"
        next="Обърнете се към главния счетоводител."
      />
    );
  }
  const [data, accounts, counterparties] = await Promise.all([
    withTenant(appPool, s.tenant, async (c) => ({
      method: await stockMethod(c),
      warehouses: (await warehouses(c)).filter((w) => w.is_active),
      items: (await stockItems(c)).filter((i) => i.is_active),
    })),
    loadAccounts(s.tenant),
    loadCounterparties(s.tenant),
  ]);
  if (!data.method || data.warehouses.length === 0 || data.items.length === 0) {
    return (
      <EmptyState
        title="Складът още не е готов за движения"
        next="Изберете метод за оценка и добавете поне един склад и един артикул в „Артикули и складове“."
      />
    );
  }
  const { from, to } = monthRange(s.period);
  const today = new Date().toISOString().slice(0, 10);
  const defaultDate = today >= from && today <= to ? today : to;
  return (
    <div className="max-w-4xl">
      <p className="mb-2 text-sm">
        <Link className="text-accent underline" href="/stock">
          ← Склад
        </Link>
      </p>
      <h1 className="mb-4 text-xl font-semibold">Ново складово движение</h1>
      <MovementForm
        defaultDate={defaultDate}
        warehouses={data.warehouses.map((w) => ({ id: w.id, label: `${w.code} ${w.name}` }))}
        items={data.items.map((i) => ({ id: i.id, label: `${i.code} ${i.name}`, uom: i.uom_code }))}
        accounts={accounts
          .filter((a) => a.isPostable && a.isActive)
          .map((a) => ({ id: a.id, label: `${a.code} ${a.name}` }))}
        counterparties={counterparties
          .filter((c) => c.isActive)
          .map((c) => ({ id: c.id, label: c.eik ? `${c.name} (${c.eik})` : c.name }))}
      />
    </div>
  );
}
