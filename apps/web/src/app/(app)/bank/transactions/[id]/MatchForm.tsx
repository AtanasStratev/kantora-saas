'use client';
import { formatAmount, formatDate, parseAmount } from '@kantora/domain';
import Decimal from 'decimal.js';
import { useRouter } from 'next/navigation';
import { useRef, useState } from 'react';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { Button, ErrorText, Kbd, inputClass } from '@/components/ui';
import { confirmMatch, undoBankMatch } from '../../../bank-match-actions';

type Opt = { id: string; label: string };
type Item = {
  key: string;
  accountId: string;
  counterpartyId: string;
  counterparty: string;
  number: string;
  date: string | null;
  /** Unpaid rest, positive. */
  open: string;
};
type SuggestionView = {
  allocations: { key: string; amount: string }[];
  reasons: string[];
  partial: boolean;
};

const toNumber = (s: string): Decimal | null => {
  const p = parseAmount(s);
  return p.ok ? new Decimal(p.value) : null;
};

/**
 * Suggestions are buttons: the first has the focus, ↑/↓ move it and Enter confirms. The
 * manual part picks documents with their amounts (a part payment is a smaller amount);
 * what is left goes to an account. Ctrl+Enter posts the manual choice.
 */
export function MatchForm({
  line,
  suggestions,
  items,
  accounts,
  counterparties,
  nextHref,
}: {
  line: { id: string; amount: string; currency: string };
  suggestions: SuggestionView[];
  items: Item[];
  accounts: Opt[];
  counterparties: Opt[];
  nextHref: string;
}) {
  const router = useRouter();
  const total = new Decimal(line.amount).abs();
  const byKey = new Map(items.map((i) => [i.key, i]));
  const [picked, setPicked] = useState<Record<string, string>>({});
  const [rest, setRest] = useState({ accountId: '', counterpartyId: '' });
  const [error, setError] = useState('');
  const [problems, setProblems] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const list = useRef<HTMLOListElement>(null);

  const allocated = Object.values(picked).reduce(
    (s, v) => s.plus(toNumber(v) ?? 0),
    new Decimal(0),
  );
  const remaining = total.minus(allocated);

  const send = (
    allocations: { key: string; amount: string }[],
    withRest: { accountId: string; counterpartyId: string; amount: string } | null,
  ) => {
    if (busy) return;
    setBusy(true);
    void confirmMatch({
      transactionId: line.id,
      allocations: allocations.map((a) => {
        const i = byKey.get(a.key);
        return {
          accountId: i?.accountId ?? '',
          counterpartyId: i?.counterpartyId ?? '',
          documentNumber: i?.number ?? '',
          amount: a.amount,
        };
      }),
      rest: withRest,
    }).then((r) => {
      setBusy(false);
      if (r.error !== undefined) {
        setError(r.error);
        setProblems(r.problems ?? []);
        return;
      }
      const sep = nextHref.includes('?') ? '&' : '?';
      router.push(`${nextHref}${sep}done=${r.entryNumber}`);
      router.refresh();
    });
  };

  const submitManual = () => {
    const allocations = Object.entries(picked).map(([key, v]) => {
      const p = parseAmount(v);
      return { key, amount: p.ok ? p.value : v };
    });
    const withRest = remaining.gt(0) ? { ...rest, amount: remaining.toFixed(2) } : null;
    if (withRest && !withRest.accountId) {
      setError('Редът не е разнесен.');
      setProblems([
        `Остават ${formatAmount(remaining)} ${line.currency}: изберете документ или сметка за остатъка.`,
      ]);
      return;
    }
    send(allocations, withRest);
  };

  const toggle = (i: Item) =>
    setPicked((p) => {
      if (i.key in p) return Object.fromEntries(Object.entries(p).filter(([k]) => k !== i.key));
      const left = total.minus(
        Object.values(p).reduce((s, v) => s.plus(toNumber(v) ?? 0), new Decimal(0)),
      );
      const amount = Decimal.max(0, Decimal.min(new Decimal(i.open), left));
      return { ...p, [i.key]: formatAmount(amount) };
    });

  const moveFocus = (e: React.KeyboardEvent, by: number) => {
    const buttons = [...(list.current?.querySelectorAll('button') ?? [])];
    const at = buttons.indexOf(e.target as HTMLButtonElement);
    if (at < 0) return;
    e.preventDefault();
    buttons[(at + by + buttons.length) % buttons.length]?.focus();
  };

  return (
    <div>
      <ErrorText>{error}</ErrorText>
      {problems.length ? (
        <ul className="mb-3 list-disc pl-5 text-sm text-negative" role="alert">
          {problems.map((p) => (
            <li key={p}>{p}</li>
          ))}
        </ul>
      ) : null}

      <section aria-labelledby="sugg-h" className="mb-6">
        <h2 id="sugg-h" className="mb-1 font-semibold">
          Предложения
        </h2>
        {suggestions.length === 0 ? (
          <p className="text-sm text-fg-muted">
            Няма предложение. Изберете документите ръчно или отнесете сумата по сметка.
          </p>
        ) : (
          <>
            <p className="mb-2 text-xs text-fg-muted">
              <Kbd>Enter</Kbd> осчетоводява избраното · <Kbd>↑</Kbd> <Kbd>↓</Kbd> сменят избора
            </p>
            <ol
              ref={list}
              className="flex flex-col gap-2"
              aria-label="Предложения за разнасяне"
              onKeyDown={(e) => {
                if (e.key === 'ArrowDown') moveFocus(e, 1);
                if (e.key === 'ArrowUp') moveFocus(e, -1);
              }}
            >
              {suggestions.map((g, n) => (
                <li key={n}>
                  <button
                    type="button"
                    autoFocus={n === 0}
                    disabled={busy}
                    onClick={() => send(g.allocations, null)}
                    className="w-full rounded border border-line-strong p-2 text-left text-sm focus:border-accent focus:outline-2 focus:outline-accent disabled:opacity-60"
                  >
                    {g.allocations.map((a) => {
                      const i = byKey.get(a.key);
                      return (
                        <span key={a.key} className="flex flex-wrap gap-x-3">
                          <span className="font-medium">№ {i?.number}</span>
                          <span>{i?.counterparty}</span>
                          <span className="tabular-nums text-fg-muted">
                            {i?.date ? formatDate(i.date) : ''}
                          </span>
                          <span className="ml-auto tabular-nums">
                            {formatAmount(a.amount)}
                            {g.partial && i ? ` от ${formatAmount(i.open)}` : ''} {line.currency}
                          </span>
                        </span>
                      );
                    })}
                    <span className="mt-1 block text-xs text-fg-muted">
                      {g.partial ? 'частично плащане · ' : ''}
                      {g.reasons.join(' · ')}
                    </span>
                  </button>
                </li>
              ))}
            </ol>
          </>
        )}
      </section>

      <section aria-labelledby="manual-h">
        <h2 id="manual-h" className="mb-1 font-semibold">
          Ръчно разнасяне
        </h2>
        <form
          method="post"
          onSubmit={(e) => {
            e.preventDefault();
            submitManual();
          }}
          onKeyDown={(e) => {
            if (e.ctrlKey && e.key === 'Enter') {
              e.preventDefault();
              submitManual();
            }
          }}
        >
          {items.length === 0 ? (
            <p className="mb-3 text-sm text-fg-muted">
              Няма отворени документи, които се плащат с{' '}
              {line.amount.startsWith('-') ? 'плащане' : 'постъпление'}.
            </p>
          ) : (
            <table className="mb-3 w-full border-collapse text-sm" aria-label="Отворени документи">
              <thead>
                <tr className="border-b border-line-strong text-left text-xs text-fg-muted">
                  <th className="px-2 py-1 font-normal">Плаща се</th>
                  <th className="px-2 py-1 font-normal">Документ</th>
                  <th className="px-2 py-1 font-normal">Контрагент</th>
                  <th className="px-2 py-1 font-normal">Дата</th>
                  <th className="px-2 py-1 text-right font-normal">Неплатено</th>
                  <th className="px-2 py-1 text-right font-normal">Сума</th>
                </tr>
              </thead>
              <tbody>
                {items.map((i) => {
                  const on = i.key in picked;
                  const id = `doc-${i.key.replace(/[^0-9a-zA-Z]/g, '')}`;
                  return (
                    <tr key={i.key} className="border-b border-line">
                      <td className="px-2 py-1">
                        <input
                          id={id}
                          type="checkbox"
                          className="size-4 accent-accent"
                          checked={on}
                          onChange={() => toggle(i)}
                        />
                      </td>
                      <td className="px-2 py-1">
                        <label htmlFor={id}>№ {i.number}</label>
                      </td>
                      <td className="px-2 py-1">{i.counterparty}</td>
                      <td className="px-2 py-1 tabular-nums">{i.date ? formatDate(i.date) : ''}</td>
                      <td className="px-2 py-1 text-right tabular-nums">{formatAmount(i.open)}</td>
                      <td className="px-2 py-1 text-right">
                        {on ? (
                          <input
                            aria-label={`Сума за № ${i.number}`}
                            inputMode="decimal"
                            autoComplete="off"
                            className={`${inputClass} w-32 text-right tabular-nums`}
                            value={picked[i.key]}
                            onChange={(e) => setPicked((p) => ({ ...p, [i.key]: e.target.value }))}
                          />
                        ) : null}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}

          <fieldset className="mb-3 rounded border border-line p-3">
            <legend className="px-1 text-sm">
              Остатък{' '}
              <span className="tabular-nums">
                {formatAmount(Decimal.max(remaining, 0))} {line.currency}
              </span>{' '}
              по сметка (такса, аванс, друго)
            </legend>
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="flex flex-col gap-1 text-xs text-fg-muted">
                <label htmlFor="rest-account">Сметка</label>
                <select
                  id="rest-account"
                  className={inputClass}
                  value={rest.accountId}
                  onChange={(e) => setRest((r) => ({ ...r, accountId: e.target.value }))}
                >
                  <option value="">— изберете —</option>
                  {accounts.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.label}
                    </option>
                  ))}
                </select>
              </div>
              <div className="flex flex-col gap-1 text-xs text-fg-muted">
                <label htmlFor="rest-counterparty">Контрагент (ако сметката изисква)</label>
                <select
                  id="rest-counterparty"
                  className={inputClass}
                  value={rest.counterpartyId}
                  onChange={(e) => setRest((r) => ({ ...r, counterpartyId: e.target.value }))}
                >
                  <option value="">— няма —</option>
                  {counterparties.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>
            {remaining.lt(0) ? (
              <p className="mt-2 text-sm text-negative">
                Избрани са {formatAmount(allocated)}, повече от сумата на реда.
              </p>
            ) : null}
          </fieldset>
          <Button type="submit" inline disabled={busy}>
            Осчетоводи · Ctrl+Enter
          </Button>
        </form>
      </section>
    </div>
  );
}

export function UndoMatch({ id }: { id: string }) {
  const router = useRouter();
  const [error, setError] = useState('');
  return (
    <span className="inline-flex items-center gap-2">
      <ConfirmDialog
        trigger={
          <Button inline variant="danger">
            Отмени разнасянето
          </Button>
        }
        title="Отмяна на разнасянето"
        description="Статията се сторнира с датата на реда и редът отново е за разнасяне. Документите отново са неплатени."
        confirmLabel="Сторнирай"
        onConfirm={() => {
          void undoBankMatch(id).then((r) => {
            if (r.error) setError(r.error);
            else router.refresh();
          });
        }}
      />
      {error ? (
        <span role="alert" className="text-sm text-negative">
          {error}
        </span>
      ) : null}
    </span>
  );
}
