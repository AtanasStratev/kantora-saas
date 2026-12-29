'use client';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { Button, ErrorText, inputClass } from '@/components/ui';
import { saveCashOrder } from '../../cash-actions';

type Opt = { id: string; label: string };

/**
 * The cash order form. Ctrl+Enter posts. At the cash payment limit the server answers
 * with a warning; the user confirms it explicitly and posts again.
 */
export function CashOrderForm({
  desks,
  deskId,
  kind,
  defaultDate,
  accounts,
  counterparties,
}: {
  desks: (Opt & { accountId: string })[];
  deskId: string;
  kind: 'receipt' | 'payment';
  defaultDate: string;
  accounts: Opt[];
  counterparties: Opt[];
}) {
  const router = useRouter();
  const blank = {
    deskId,
    kind,
    orderDate: defaultDate,
    personName: '',
    counterpartyId: '',
    basis: '',
    amount: '',
    contraAccountId: '',
    documentNumber: '',
    documentDate: '',
  };
  const [v, setV] = useState(blank);
  const [error, setError] = useState('');
  const [problems, setProblems] = useState<string[]>([]);
  const [warning, setWarning] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const [done, setDone] = useState<{ id: string; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof blank) => (e: { target: { value: string } }) => {
    setV((x) => ({ ...x, [k]: e.target.value }));
    if (k === 'amount') {
      setWarning('');
      setConfirmed(false);
    }
  };
  const cashAccount = desks.find((d) => d.id === v.deskId)?.accountId;

  const submit = () => {
    if (busy) return;
    setBusy(true);
    setDone(null);
    void saveCashOrder({ ...v, amount: v.amount.replace(',', '.'), confirmLimit: confirmed }).then(
      (r) => {
        setBusy(false);
        if (r.error !== undefined) {
          setError(r.error);
          setProblems(r.problems ?? []);
          setWarning(r.limitWarning ?? '');
          return;
        }
        const title = `${v.kind === 'receipt' ? 'Приходен' : 'Разходен'} касов ордер № ${r.number}`;
        setDone({ id: r.orderId, text: `${title} е осчетоводен: статия № ${r.entryNumber}.` });
        setError('');
        setProblems([]);
        setWarning('');
        setConfirmed(false);
        setV({ ...blank, kind: v.kind, deskId: v.deskId, orderDate: v.orderDate });
        document.getElementById('co-person')?.focus();
        router.refresh();
      },
    );
  };

  const field = (id: string, label: string, el: React.ReactNode) => (
    <div className="flex flex-col gap-1 text-xs text-fg-muted">
      <label htmlFor={id}>{label}</label>
      {el}
    </div>
  );

  return (
    <form
      method="post"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
      onKeyDown={(e) => {
        if (e.ctrlKey && e.key === 'Enter') {
          e.preventDefault();
          submit();
        }
      }}
    >
      <div className="mb-4 grid gap-3 sm:grid-cols-2">
        {field(
          'co-kind',
          'Вид',
          <select
            id="co-kind"
            className={inputClass}
            value={v.kind}
            onChange={set('kind')}
            autoFocus
          >
            <option value="receipt">Приходен касов ордер (приход в касата)</option>
            <option value="payment">Разходен касов ордер (плащане от касата)</option>
          </select>,
        )}
        {field(
          'co-desk',
          'Каса',
          <select id="co-desk" className={inputClass} value={v.deskId} onChange={set('deskId')}>
            {desks.map((d) => (
              <option key={d.id} value={d.id}>
                {d.label}
              </option>
            ))}
          </select>,
        )}
        {field(
          'co-date',
          'Дата',
          <input
            id="co-date"
            type="date"
            className={inputClass}
            value={v.orderDate}
            onChange={set('orderDate')}
          />,
        )}
        {field(
          'co-amount',
          'Сума',
          <input
            id="co-amount"
            inputMode="decimal"
            autoComplete="off"
            className={`${inputClass} text-right tabular-nums`}
            value={v.amount}
            onChange={set('amount')}
          />,
        )}
        {field(
          'co-person',
          v.kind === 'receipt' ? 'Получено от (име)' : 'Платено на (име)',
          <input
            id="co-person"
            autoComplete="off"
            maxLength={150}
            className={inputClass}
            value={v.personName}
            onChange={set('personName')}
          />,
        )}
        {field(
          'co-counterparty',
          'Контрагент (ако има)',
          <select
            id="co-counterparty"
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
        )}
        <div className="sm:col-span-2">
          {field(
            'co-basis',
            'Основание',
            <input
              id="co-basis"
              autoComplete="off"
              maxLength={500}
              className={inputClass}
              value={v.basis}
              onChange={set('basis')}
            />,
          )}
        </div>
        {field(
          'co-contra',
          'Кореспондираща сметка',
          <select
            id="co-contra"
            className={inputClass}
            value={v.contraAccountId}
            onChange={set('contraAccountId')}
          >
            <option value="">— изберете —</option>
            {accounts
              .filter((a) => a.id !== cashAccount)
              .map((a) => (
                <option key={a.id} value={a.id}>
                  {a.label}
                </option>
              ))}
          </select>,
        )}
        <div className="grid grid-cols-2 gap-3">
          {field(
            'co-docnum',
            'Документ № (ако има)',
            <input
              id="co-docnum"
              autoComplete="off"
              maxLength={50}
              className={inputClass}
              value={v.documentNumber}
              onChange={set('documentNumber')}
            />,
          )}
          {field(
            'co-docdate',
            'от дата',
            <input
              id="co-docdate"
              type="date"
              className={inputClass}
              value={v.documentDate}
              onChange={set('documentDate')}
            />,
          )}
        </div>
      </div>
      {warning ? (
        <div role="alert" className="mb-3 rounded border border-negative p-3 text-sm">
          <p className="mb-2">{warning}</p>
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={confirmed}
              onChange={(e) => setConfirmed(e.target.checked)}
            />
            Потвърждавам, че плащането е по изключение от закона
          </label>
        </div>
      ) : null}
      {error ? <ErrorText>{error}</ErrorText> : null}
      {problems.length ? (
        <ul className="mb-3 list-disc pl-5 text-sm text-negative">
          {problems.map((p) => (
            <li key={p}>{p}</li>
          ))}
        </ul>
      ) : null}
      {done ? (
        <p role="status" className="mb-3 text-sm text-positive">
          {done.text}{' '}
          <a className="text-accent underline" href={`/cash/orders/${done.id}`}>
            Отпечатай
          </a>
        </p>
      ) : null}
      <Button inline type="submit" disabled={busy || (warning !== '' && !confirmed)}>
        {busy ? 'Запис…' : 'Осчетоводи (Ctrl+Enter)'}
      </Button>
    </form>
  );
}
