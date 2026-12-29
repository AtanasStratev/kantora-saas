'use client';
import { STOCK_MOVEMENT_TYPES } from '@kantora/domain';
import { useRouter } from 'next/navigation';
import { useRef, useState, type ChangeEvent, type ReactNode } from 'react';
import { Button, ErrorText, inputClass } from '@/components/ui';
import { saveStockMovement } from '../../stock-actions';

type Opt = { id: string; label: string };
type Line = { itemId: string; quantity: string; value: string };
const empty = (): Line => ({ itemId: '', quantity: '', value: '' });

const GROUPS = [
  { label: 'Постъпване', direction: 'in' },
  { label: 'Изписване', direction: 'out' },
  { label: 'Между складове', direction: 'transfer' },
] as const;

/**
 * A stock movement, keyboard first: Ctrl+Enter posts, Alt+N adds a line. The value is
 * typed for receipts and the opening stock; for issues and transfers the program computes
 * it by the company's method when posting (ADR-0056).
 */
export function MovementForm({
  defaultDate,
  warehouses,
  items,
  accounts,
  counterparties,
}: {
  defaultDate: string;
  warehouses: Opt[];
  items: (Opt & { uom: string })[];
  accounts: Opt[];
  counterparties: Opt[];
}) {
  const router = useRouter();
  const [v, setV] = useState({
    type: '10',
    date: defaultDate,
    warehouseId: warehouses[0]?.id ?? '',
    toWarehouseId: '',
    counterpartyId: '',
    documentType: '',
    documentNumber: '',
    documentDate: '',
    description: '',
    contraAccountId: '',
  });
  const [lines, setLines] = useState<Line[]>([empty()]);
  const [error, setError] = useState('');
  const [problems, setProblems] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const firstItem = useRef<HTMLSelectElement[]>([]);

  const direction =
    v.type === 'opening'
      ? 'opening'
      : (STOCK_MOVEMENT_TYPES.find((t) => t.code === v.type)?.direction ?? 'in');
  const valued = direction === 'in' || direction === 'opening';
  const posts = direction === 'in' || direction === 'out';
  const uomOf = new Map(items.map((i) => [i.id, i.uom]));

  const set = (k: keyof typeof v) => (e: ChangeEvent<HTMLInputElement | HTMLSelectElement>) =>
    setV((s) => ({ ...s, [k]: e.target.value }));
  const setLine = (i: number, k: keyof Line, value: string) =>
    setLines((ls) => ls.map((l, j) => (j === i ? { ...l, [k]: value } : l)));
  const addLine = () => {
    setLines((ls) => [...ls, empty()]);
    setTimeout(() => firstItem.current[lines.length]?.focus(), 0);
  };

  async function submit() {
    if (busy) return;
    setBusy(true);
    const r = await saveStockMovement({
      ...v,
      toWarehouseId: direction === 'transfer' ? v.toWarehouseId : '',
      contraAccountId: posts ? v.contraAccountId : '',
      lines: lines.map((l) => ({ ...l, value: valued ? l.value : '' })),
    });
    setBusy(false);
    if (r.error !== undefined) {
      setError(r.error);
      setProblems(r.problems ?? []);
      return;
    }
    router.push(`/stock/movements/${r.movementId}?posted=1`);
  }

  const field = (id: string, label: string, el: ReactNode, hint?: string) => (
    <div className="flex flex-col gap-1 text-sm">
      <label htmlFor={id}>{label}</label>
      {el}
      {hint ? <span className="text-xs text-fg-muted">{hint}</span> : null}
    </div>
  );

  return (
    <form
      method="post"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
      onKeyDown={(e) => {
        if (e.ctrlKey && e.key === 'Enter') {
          e.preventDefault();
          void submit();
        } else if (e.altKey && (e.key === 'n' || e.key === 'N' || e.code === 'KeyN')) {
          e.preventDefault();
          addLine();
        }
      }}
    >
      <div className="mb-4 grid gap-3 sm:grid-cols-2">
        {field(
          'sm-type',
          'Вид на движението (код на НАП)',
          <select
            id="sm-type"
            className={inputClass}
            value={v.type}
            onChange={set('type')}
            autoFocus
          >
            {GROUPS.map((g) => (
              <optgroup key={g.direction} label={g.label}>
                {STOCK_MOVEMENT_TYPES.filter((t) => t.direction === g.direction).map((t) => (
                  <option key={t.code} value={t.code}>
                    {t.code} {t.label}
                  </option>
                ))}
              </optgroup>
            ))}
            <optgroup label="Начало на склада">
              <option value="opening">Начална наличност</option>
            </optgroup>
          </select>,
        )}
        {field(
          'sm-date',
          'Дата',
          <input
            id="sm-date"
            type="date"
            className={inputClass}
            value={v.date}
            onChange={set('date')}
          />,
        )}
        {field(
          'sm-wh',
          direction === 'transfer' ? 'От склад' : 'Склад',
          <select
            id="sm-wh"
            className={inputClass}
            value={v.warehouseId}
            onChange={set('warehouseId')}
          >
            {warehouses.map((w) => (
              <option key={w.id} value={w.id}>
                {w.label}
              </option>
            ))}
          </select>,
        )}
        {direction === 'transfer'
          ? field(
              'sm-to',
              'Към склад',
              <select
                id="sm-to"
                className={inputClass}
                value={v.toWarehouseId}
                onChange={set('toWarehouseId')}
              >
                <option value="">— изберете —</option>
                {warehouses
                  .filter((w) => w.id !== v.warehouseId)
                  .map((w) => (
                    <option key={w.id} value={w.id}>
                      {w.label}
                    </option>
                  ))}
              </select>,
            )
          : null}
        {posts
          ? field(
              'sm-contra',
              'Кореспондираща сметка',
              <select
                id="sm-contra"
                className={inputClass}
                value={v.contraAccountId}
                onChange={set('contraAccountId')}
              >
                <option value="">— без статия (само наличност) —</option>
                {accounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.label}
                  </option>
                ))}
              </select>,
              direction === 'in'
                ? 'Със сметка: Дт сметката на артикула / Кт тази. Без: покупката вече е осчетоводена.'
                : 'Със сметка: Дт тази / Кт сметката на артикула, по изчислената стойност.',
            )
          : null}
        {direction !== 'opening' && direction !== 'transfer'
          ? field(
              'sm-cp',
              'Контрагент',
              <select
                id="sm-cp"
                className={inputClass}
                value={v.counterpartyId}
                onChange={set('counterpartyId')}
              >
                <option value="">— няма —</option>
                {counterparties.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.label}
                  </option>
                ))}
              </select>,
            )
          : null}
        {field(
          'sm-doctype',
          'Вид документ',
          <input
            id="sm-doctype"
            className={inputClass}
            value={v.documentType}
            onChange={set('documentType')}
            placeholder="напр. Фактура, Стокова разписка"
            maxLength={35}
            autoComplete="off"
          />,
        )}
        <div className="grid grid-cols-2 gap-3">
          {field(
            'sm-docno',
            'Номер на документа',
            <input
              id="sm-docno"
              className={inputClass}
              value={v.documentNumber}
              onChange={set('documentNumber')}
              maxLength={35}
              autoComplete="off"
            />,
          )}
          {field(
            'sm-docdate',
            'Дата на документа',
            <input
              id="sm-docdate"
              type="date"
              className={inputClass}
              value={v.documentDate}
              onChange={set('documentDate')}
            />,
          )}
        </div>
        <div className="sm:col-span-2">
          {field(
            'sm-desc',
            'Описание',
            <input
              id="sm-desc"
              className={inputClass}
              value={v.description}
              onChange={set('description')}
              maxLength={256}
              autoComplete="off"
            />,
          )}
        </div>
      </div>

      <table className="mb-2 w-full border-collapse text-sm" aria-label="Редове на движението">
        <thead>
          <tr className="border-b border-line-strong text-left text-xs text-fg-muted">
            <th className="w-8 px-1 py-1 font-normal">№</th>
            <th className="px-1 py-1 font-normal">Артикул</th>
            <th className="w-36 px-1 py-1 text-right font-normal">Количество</th>
            <th className="w-16 px-1 py-1 font-normal">Мярка</th>
            {valued ? <th className="w-36 px-1 py-1 text-right font-normal">Стойност</th> : null}
            <th className="w-10 px-1 py-1 font-normal" />
          </tr>
        </thead>
        <tbody>
          {lines.map((l, i) => (
            <tr key={i} className="border-b border-line">
              <td className="px-1 py-1 tabular-nums">{i + 1}</td>
              <td className="px-1 py-1">
                <select
                  ref={(el) => {
                    if (el) firstItem.current[i] = el;
                  }}
                  aria-label={`Ред ${i + 1}: артикул`}
                  className={`${inputClass} w-full`}
                  value={l.itemId}
                  onChange={(e) => setLine(i, 'itemId', e.target.value)}
                >
                  <option value="">— изберете —</option>
                  {items.map((it) => (
                    <option key={it.id} value={it.id}>
                      {it.label}
                    </option>
                  ))}
                </select>
              </td>
              <td className="px-1 py-1">
                <input
                  aria-label={`Ред ${i + 1}: количество`}
                  className={`${inputClass} w-full text-right tabular-nums`}
                  inputMode="decimal"
                  value={l.quantity}
                  onChange={(e) => setLine(i, 'quantity', e.target.value)}
                  autoComplete="off"
                />
              </td>
              <td className="px-1 py-1 text-fg-muted">{uomOf.get(l.itemId) ?? ''}</td>
              {valued ? (
                <td className="px-1 py-1">
                  <input
                    aria-label={`Ред ${i + 1}: стойност`}
                    className={`${inputClass} w-full text-right tabular-nums`}
                    inputMode="decimal"
                    value={l.value}
                    onChange={(e) => setLine(i, 'value', e.target.value)}
                    autoComplete="off"
                  />
                </td>
              ) : null}
              <td className="px-1 py-1">
                {lines.length > 1 ? (
                  <button
                    type="button"
                    className="text-xs text-negative underline"
                    aria-label={`Махни ред ${i + 1}`}
                    onClick={() => setLines((ls) => ls.filter((_, j) => j !== i))}
                  >
                    махни
                  </button>
                ) : null}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="mb-4 flex flex-wrap items-center gap-3 text-sm">
        <button type="button" className="text-accent underline" onClick={addLine}>
          Добави ред (Alt+N)
        </button>
        {!valued ? (
          <span className="text-fg-muted">
            Стойността се изчислява при осчетоводяването по метода на фирмата.
          </span>
        ) : null}
      </p>
      <ErrorText>{error}</ErrorText>
      {problems.length ? (
        <ul className="mb-3 list-disc pl-5 text-sm text-negative">
          {problems.map((p) => (
            <li key={p}>{p}</li>
          ))}
        </ul>
      ) : null}
      <Button inline type="submit" disabled={busy}>
        {busy ? 'Запис…' : 'Осчетоводи (Ctrl+Enter)'}
      </Button>
    </form>
  );
}
