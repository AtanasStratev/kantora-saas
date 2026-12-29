'use client';
import { useRouter } from 'next/navigation';
import { useRef, useState, type FormEvent } from 'react';
import { Button, ErrorText, Field, inputClass } from '@/components/ui';
import { addBankAccount, toggleBankAccount } from '../bank-actions';
import { SavingCheckbox } from '../counterparties/forms';

/** A new bank account; the IBAN is encrypted on the server before it is stored. */
export function NewBankAccountForm({ accounts }: { accounts: { id: string; label: string }[] }) {
  const router = useRouter();
  const form = useRef<HTMLFormElement>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setBusy(true);
    setError('');
    const d = new FormData(e.currentTarget);
    const r = await addBankAccount({
      name: String(d.get('ba-name')),
      bankName: String(d.get('ba-bank')),
      iban: String(d.get('ba-iban')),
      currency: String(d.get('ba-currency')),
      accountId: String(d.get('ba-account')),
    });
    setBusy(false);
    if (r.error !== undefined) {
      setError(r.error);
      return;
    }
    form.current?.reset();
    form.current?.querySelector<HTMLInputElement>('#ba-name')?.focus();
    router.refresh();
  }

  return (
    <form method="post" ref={form} onSubmit={onSubmit} noValidate>
      <ErrorText>{error}</ErrorText>
      <Field label="Наименование" id="ba-name" required autoComplete="off" autoFocus />
      <Field label="Банка" id="ba-bank" autoComplete="off" />
      <Field
        label="IBAN"
        id="ba-iban"
        required
        autoComplete="off"
        spellCheck={false}
        hint="Пази се криптиран."
      />
      <Field
        label="Валута"
        id="ba-currency"
        required
        autoComplete="off"
        defaultValue="EUR"
        maxLength={3}
      />
      <div className="mb-3 flex flex-col gap-1 text-sm">
        <label htmlFor="ba-account">Сметка от сметкоплана</label>
        <select id="ba-account" name="ba-account" className={inputClass} defaultValue="">
          <option value="">— изберете —</option>
          {accounts.map((a) => (
            <option key={a.id} value={a.id}>
              {a.label}
            </option>
          ))}
        </select>
      </div>
      <Button type="submit" disabled={busy}>
        {busy ? 'Запис…' : 'Добави сметка'}
      </Button>
    </form>
  );
}

export function BankAccountActive({ id, active }: { id: string; active: boolean }) {
  return <SavingCheckbox label="активна" checked={active} save={(v) => toggleBankAccount(id, v)} />;
}
