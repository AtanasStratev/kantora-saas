'use client';
import { ASSET_CHANGE_LABEL } from '@kantora/domain';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { Button, ErrorText, Field, Kbd, inputClass } from '@/components/ui';
import { addChange, removeChange, type AssetChangeForm } from '../../../asset-actions';

type Kind = keyof typeof ASSET_CHANGE_LABEL;

const EMPTY: AssetChangeForm = {
  kind: 'improvement',
  date: '',
  year: '',
  amount: '',
  usefulLifeMonths: '',
  residualValue: '',
  taxRate: '',
  document: '',
};

/**
 * A change of the asset (ADR-0034). The fields follow the kind; Ctrl+Enter records it
 * from anywhere in the form.
 */
export function ChangeForm({ assetId, hasTax }: { assetId: string; hasTax: boolean }) {
  const router = useRouter();
  const [v, setV] = useState<AssetChangeForm>(EMPTY);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const set = (k: keyof AssetChangeForm) => (e: { target: { value: string } }) =>
    setV({ ...v, [k]: e.target.value });

  async function submit() {
    setError('');
    setBusy(true);
    const r = await addChange(assetId, v);
    setBusy(false);
    if (r.error !== undefined) {
      setError(r.error);
      return;
    }
    setV({ ...EMPTY, kind: v.kind });
    router.refresh();
  }

  const kinds = (Object.keys(ASSET_CHANGE_LABEL) as Kind[]).filter(
    (k) => hasTax || k !== 'tax_rate',
  );

  return (
    <form
      method="post"
      className="rounded border border-line bg-surface-raised p-4"
      aria-label="Нова промяна"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
      onKeyDown={(e) => {
        if (e.ctrlKey && e.key === 'Enter') {
          e.preventDefault();
          void submit();
        }
      }}
    >
      <h3 className="mb-3 font-semibold">Нова промяна</h3>
      <div className="mb-3 flex flex-col gap-1">
        <label htmlFor="change-kind" className="text-xs text-fg-muted">
          Вид на промяната
        </label>
        <select
          id="change-kind"
          className={`${inputClass} max-w-md`}
          value={v.kind}
          onChange={(e) => setV({ ...EMPTY, kind: e.target.value as Kind })}
        >
          {kinds.map((k) => (
            <option key={k} value={k}>
              {ASSET_CHANGE_LABEL[k]}
            </option>
          ))}
        </select>
      </div>
      <div className="grid gap-x-4 sm:grid-cols-2">
        {v.kind === 'tax_rate' ? (
          <>
            <Field
              id="change-year"
              label="Година"
              inputMode="numeric"
              value={v.year}
              onChange={set('year')}
              hint="Нормата се определя веднъж за годината (ЗКПО, чл. 55)."
            />
            <Field
              id="change-rate"
              label="Данъчна норма, %"
              inputMode="decimal"
              value={v.taxRate}
              onChange={set('taxRate')}
            />
          </>
        ) : (
          <Field
            id="change-date"
            label={
              v.kind === 'improvement'
                ? 'Дата на завършване'
                : v.kind === 'suspend'
                  ? 'Изведен от употреба на'
                  : v.kind === 'resume'
                    ? 'Върнат в употреба на'
                    : 'Дата на промяната'
            }
            type="date"
            value={v.date}
            onChange={set('date')}
            hint="Счетоводно действа от следващия месец."
          />
        )}
        {v.kind === 'improvement' ? (
          <Field
            id="change-amount"
            label="Сума на разхода"
            inputMode="decimal"
            value={v.amount}
            onChange={set('amount')}
            hint="Във валутата на книгите към датата."
          />
        ) : null}
        {v.kind === 'improvement' || v.kind === 'revision' ? (
          <Field
            id="change-life"
            label={
              v.kind === 'improvement'
                ? 'Нов полезен живот, месеци (по желание)'
                : 'Нов полезен живот, месеци'
            }
            inputMode="numeric"
            value={v.usefulLifeMonths}
            onChange={set('usefulLifeMonths')}
            hint="Общо, от въвеждането в употреба."
          />
        ) : null}
        {v.kind === 'revision' ? (
          <Field
            id="change-residual"
            label="Нова остатъчна стойност"
            inputMode="decimal"
            value={v.residualValue}
            onChange={set('residualValue')}
          />
        ) : null}
        <Field
          id="change-document"
          label="Документ"
          value={v.document}
          onChange={set('document')}
        />
      </div>
      <ErrorText>{error}</ErrorText>
      <Button inline type="submit" disabled={busy}>
        {busy ? 'Записване…' : 'Запиши промяната'} <Kbd>Ctrl</Kbd>+<Kbd>Enter</Kbd>
      </Button>
    </form>
  );
}

/** Removes a change entered by mistake. */
export function RemoveChange({ id, label }: { id: string; label: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  return (
    <>
      <Button
        inline
        variant="ghost"
        type="button"
        disabled={busy}
        aria-label={`Премахни ${label}`}
        onClick={async () => {
          setError('');
          setBusy(true);
          const r = await removeChange(id);
          setBusy(false);
          if (r.error !== undefined) setError(r.error);
          else router.refresh();
        }}
      >
        Премахни
      </Button>
      {error ? (
        <span role="alert" className="ml-2 text-negative">
          {error}
        </span>
      ) : null}
    </>
  );
}
