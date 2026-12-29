'use client';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { Button, inputClass } from '@/components/ui';
import { saveStatementClosing } from '../../../bank-match-actions';

/** The bank's closing balance, typed from the statement; Enter saves (empty clears). */
export function ClosingForm({
  statementId,
  date,
  balance,
}: {
  statementId: string;
  date: string;
  balance: string;
}) {
  const router = useRouter();
  const [v, setV] = useState({ date, balance });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  return (
    <form
      method="post"
      className="flex flex-wrap items-end gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (busy) return;
        setBusy(true);
        void saveStatementClosing({ statementId, ...v }).then((r) => {
          setBusy(false);
          setError(r.error ?? '');
          if (!r.error) router.refresh();
        });
      }}
    >
      <div className="flex flex-col gap-1 text-xs text-fg-muted">
        <label htmlFor="closing-date">Дата на крайното салдо</label>
        <input
          id="closing-date"
          type="date"
          className={inputClass}
          value={v.date}
          onChange={(e) => setV((x) => ({ ...x, date: e.target.value }))}
        />
      </div>
      <div className="flex flex-col gap-1 text-xs text-fg-muted">
        <label htmlFor="closing-balance">Крайно салдо по извлечението</label>
        <input
          id="closing-balance"
          inputMode="decimal"
          autoComplete="off"
          className={`${inputClass} w-40 text-right tabular-nums`}
          value={v.balance}
          onChange={(e) => setV((x) => ({ ...x, balance: e.target.value }))}
        />
      </div>
      <Button type="submit" inline variant="secondary" disabled={busy}>
        Запази
      </Button>
      {error ? (
        <p role="alert" className="w-full text-sm text-negative">
          {error}
        </p>
      ) : null}
    </form>
  );
}
