'use client';
import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { Button, ErrorText, Field, inputClass } from '@/components/ui';
import { removeChildRelief, saveChildRelief } from '../../payroll-actions';

export function ChildReliefForm({ employeeId }: { employeeId: string }) {
  const router = useRouter();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    setBusy(true);
    const r = await saveChildRelief({
      employeeId,
      declaredOn: String(f.get('cr-date') ?? ''),
      children: Number(f.get('cr-children') ?? 0),
      disabledChildren: Number(String(f.get('cr-disabled') ?? '0') || 0),
    });
    setBusy(false);
    if (r.error !== undefined) setError(r.error);
    else {
      setError('');
      router.refresh();
    }
  }
  return (
    <form
      method="post"
      onSubmit={onSubmit}
      noValidate
      aria-label="Декларация за облекчение за деца"
    >
      <Field label="Дата на декларацията" id="cr-date" type="date" required />
      <div className="mb-3 flex flex-col gap-1 text-xs text-fg-muted">
        <label htmlFor="cr-children">Ненавършили пълнолетие деца</label>
        <select id="cr-children" name="cr-children" className={inputClass} defaultValue={1}>
          <option value={0}>няма (само дете с увреждане)</option>
          <option value={1}>1</option>
          <option value={2}>2</option>
          <option value={3}>3 и повече</option>
        </select>
      </div>
      <Field
        label="От тях деца с 50 и над 50 % увреждане"
        id="cr-disabled"
        inputMode="numeric"
        autoComplete="off"
        defaultValue="0"
        hint="Декларира се, че условията на чл. 22в и 22г ЗДДФЛ са изпълнени, другият родител няма да ползва облекчението авансово и няма да го ползва при друг работодател (за 2026 г.: § 3, ал. 5; от 2027 г.: чл. 22г¹, ал. 2)."
      />
      <ErrorText>{error}</ErrorText>
      <Button inline type="submit" disabled={busy}>
        {busy ? 'Запис…' : 'Запиши декларацията'}
      </Button>
    </form>
  );
}

export function DeleteChildReliefButton({
  employeeId,
  year,
}: {
  employeeId: string;
  year: number;
}) {
  const router = useRouter();
  const [error, setError] = useState('');
  return (
    <span>
      <ConfirmDialog
        trigger={
          <Button inline variant="secondary" aria-label={`Оттегли декларацията за ${year} г.`}>
            Оттегли…
          </Button>
        }
        title={`Оттегляне на декларацията за ${year} г.`}
        description="Облекчението спира за ведомостите, изчислени след това. Одобрените ведомости не се променят."
        confirmLabel="Оттегли"
        onConfirm={() =>
          void removeChildRelief({ employeeId, year }).then((r) => {
            if (r.error !== undefined) setError(r.error);
            router.refresh();
          })
        }
      />
      <ErrorText>{error}</ErrorText>
    </span>
  );
}
