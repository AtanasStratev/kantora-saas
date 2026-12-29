'use client';
import { useRouter } from 'next/navigation';
import { useRef, useState, type FormEvent } from 'react';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { Button, ErrorText, Field, inputClass } from '@/components/ui';
import { addCashDesk, annulOrder } from '../cash-actions';

export function NewCashDeskForm({ accounts }: { accounts: { id: string; label: string }[] }) {
  const router = useRouter();
  const form = useRef<HTMLFormElement>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setBusy(true);
    const d = new FormData(e.currentTarget);
    const r = await addCashDesk({
      name: String(d.get('desk-name')),
      accountId: String(d.get('desk-account')),
    });
    setBusy(false);
    if (r.error !== undefined) {
      setError(r.error);
      return;
    }
    setError('');
    form.current?.reset();
    router.refresh();
  }
  return (
    <form method="post" ref={form} onSubmit={onSubmit} noValidate>
      <ErrorText>{error}</ErrorText>
      <Field label="Наименование на касата" id="desk-name" required autoComplete="off" />
      <div className="mb-3 flex flex-col gap-1 text-sm">
        <label htmlFor="desk-account">Сметка от сметкоплана</label>
        <select id="desk-account" name="desk-account" className={inputClass} defaultValue="">
          <option value="">— изберете —</option>
          {accounts.map((a) => (
            <option key={a.id} value={a.id}>
              {a.label}
            </option>
          ))}
        </select>
      </div>
      <Button type="submit" disabled={busy}>
        {busy ? 'Запис…' : 'Добави каса'}
      </Button>
    </form>
  );
}

/** ЗСч чл. 8: annulment by reversal, after a typed confirmation. */
export function AnnulButton({ id, title }: { id: string; title: string }) {
  const router = useRouter();
  const [error, setError] = useState('');
  return (
    <span className="inline-flex items-center gap-2">
      <ConfirmDialog
        trigger={
          <button type="button" className="text-xs text-negative underline">
            Анулирай
          </button>
        }
        title={`Анулиране: ${title}`}
        description="Статията на ордера се сторнира на същата дата. Номерът остава зает, а ордерът се маркира като анулиран. Това не може да се върне; за вярната сума се съставя нов ордер."
        confirmLabel="Анулирай"
        typeToConfirm="анулирай"
        onConfirm={() => {
          void annulOrder(id).then((r) => {
            if (r.error !== undefined) setError(r.error);
            else {
              setError('');
              router.refresh();
            }
          });
        }}
      />
      {error ? (
        <span role="alert" className="text-xs text-negative">
          {error}
        </span>
      ) : null}
    </span>
  );
}
