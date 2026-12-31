import { EmptyState } from '@/components/ui';
import { monthRange, StockTabs, stockScope } from '../common';
import { StockImportForm } from './StockImportForm';
import { allowed } from '@/lib/allowed';

/** Warehouse import from Excel: warehouses, items, opening stock (ADR-0056). */
export default async function StockImportPage() {
  const s = await stockScope();
  if ('screen' in s) return s.screen;
  if (!allowed(s.role, 'accounting.post')) {
    return (
      <EmptyState
        title="Нямате право да въвеждате в склада"
        next="Обърнете се към главния счетоводител."
      />
    );
  }
  const defaultDate = s.period ? monthRange(s.period).from : new Date().toISOString().slice(0, 10);
  return (
    <section className="max-w-5xl">
      <h1 className="mb-3 text-xl font-semibold">Склад — внос от Excel</h1>
      <StockTabs current="/stock/import" />
      <p className="mb-3 max-w-3xl text-sm text-fg-muted">
        Складовете, артикулите и началните наличности от досегашната програма. Вносът не
        осчетоводява: стойността на запасите е в началните салда на сметките, а равняването в
        „Наличности и равняване“ показва дали двете съвпадат.
      </p>
      <p className="mb-4 text-sm">
        <a className="text-accent underline" href="/stock-import-template" download>
          Изтегли празния шаблон за склад (.xlsx)
        </a>
      </p>
      <StockImportForm defaultDate={defaultDate} />
    </section>
  );
}
