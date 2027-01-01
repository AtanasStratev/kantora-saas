'use client';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { Button, ErrorText, Field } from '@/components/ui';
import { withdrawDocument } from '../../../vat-actions';

/** Takes a document entered by mistake out of its ledger (ADR-0079); it asks for the reason. */
export function WithdrawForm({ documentId, number }: { documentId: string; number: string }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  if (!open) {
    return (
      <Button inline variant="danger" onClick={() => setOpen(true)}>
        Въведен е по погрешка
      </Button>
    );
  }
  return (
    <form
      method="post"
      className="max-w-lg rounded border border-line p-4"
      onSubmit={(e) => {
        e.preventDefault();
        setBusy(true);
        setError('');
        void withdrawDocument({ documentId, reason }).then((r) => {
          setBusy(false);
          if (r.error !== undefined) setError([r.error, ...(r.problems ?? [])].join(' '));
          else router.refresh();
        });
      }}
    >
      <p className="mb-3 text-sm">
        Документ № {number} излиза от дневника, а статията му се сторнира със същата дата.
        Действието не може да се отмени, но верният документ може да се въведе отново със същия
        номер. Ако декларацията за месеца вече е подадена, уточнете с НАП как се поправя (ЗДДС, чл.
        126).
      </p>
      <Field
        id="withdraw-reason"
        label="Какво е сгрешено"
        value={reason}
        maxLength={500}
        required
        autoFocus
        onChange={(e) => setReason(e.target.value)}
      />
      <ErrorText>{error}</ErrorText>
      <div className="flex gap-3">
        <Button inline variant="danger" type="submit" disabled={busy}>
          {busy ? 'Премахване…' : 'Премахни от дневника'}
        </Button>
        <Button inline variant="secondary" type="button" onClick={() => setOpen(false)}>
          Отказ
        </Button>
      </div>
    </form>
  );
}
