'use client';
import { SAFT_ACCOUNT_TYPES, SAFT_ACCOUNT_TYPE_LABEL, type SaftAccountType } from '@kantora/domain';
import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import { inputClass } from '@/components/ui';
import { fillSaftSuggestions, saveAccountSaft } from '../../saft-actions';

/** One account's SAF-T code and type; Enter or "Запиши" saves (ADR-0055). */
export function SaftAccountForm({
  accountId,
  accountCode,
  code,
  type,
  suggestedCode,
  suggestedType,
}: {
  accountId: string;
  accountCode: string;
  code: string | null;
  type: SaftAccountType | null;
  suggestedCode: string | null;
  suggestedType: SaftAccountType | null;
}) {
  const router = useRouter();
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const data = new FormData(e.currentTarget);
    setBusy(true);
    setError('');
    setSaved(false);
    const r = await saveAccountSaft({
      accountId,
      code: String(data.get('code') ?? ''),
      type: String(data.get('type') ?? '') as SaftAccountType | '',
    });
    setBusy(false);
    if (r.error) {
      setError(r.error);
      return;
    }
    setSaved(true);
    router.refresh();
  }

  const errId = `saft-err-${accountId}`;
  return (
    <form method="post" onSubmit={onSubmit} className="flex flex-wrap items-center gap-2">
      <input
        name="code"
        defaultValue={code ?? suggestedCode ?? ''}
        list="nra-accounts"
        inputMode="numeric"
        autoComplete="off"
        aria-label={`Код по SAF-T на сметка ${accountCode}`}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? errId : undefined}
        className={`${inputClass} w-24 tabular-nums`}
      />
      <select
        name="type"
        defaultValue={type ?? suggestedType ?? ''}
        aria-label={`Вид на сметка ${accountCode} по SAF-T`}
        className={`${inputClass} w-40`}
      >
        <option value="">не е посочен</option>
        {SAFT_ACCOUNT_TYPES.map((t) => (
          <option key={t} value={t}>
            {SAFT_ACCOUNT_TYPE_LABEL[t]}
          </option>
        ))}
      </select>
      <button
        type="submit"
        disabled={busy}
        className="rounded border border-line px-2 py-1 text-xs"
        aria-label={`Запиши SAF-T за сметка ${accountCode}`}
      >
        {busy ? 'Запис…' : 'Запиши'}
      </button>
      {saved ? (
        <span role="status" className="text-xs text-positive">
          записано
        </span>
      ) : null}
      {error ? (
        <span id={errId} role="alert" className="w-full text-xs text-negative">
          {error}
        </span>
      ) : null}
    </form>
  );
}

export function FillSuggestionsButton({ version, count }: { version: string; count: number }) {
  const router = useRouter();
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);
  return (
    <span className="flex items-center gap-3">
      <button
        type="button"
        disabled={busy || count === 0}
        onClick={async () => {
          setBusy(true);
          const r = await fillSaftSuggestions(version);
          setBusy(false);
          setMsg(r.error ?? `Попълнени са ${r.filled} сметки. Прегледайте ги.`);
          router.refresh();
        }}
        className="rounded bg-accent px-3 py-1.5 font-medium text-accent-fg disabled:opacity-60"
      >
        Попълни предложенията ({count})
      </button>
      <span role="status" className="text-sm">
        {msg}
      </span>
    </span>
  );
}
