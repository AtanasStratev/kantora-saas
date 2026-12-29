'use client';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { Button, ErrorText, inputClass } from '@/components/ui';
import { saveVatNumber } from '../../vat-actions';

/** The company's VAT number: it goes in every record of the NAP files. */
export function VatNumberForm({ vatNumber, canEdit }: { vatNumber: string; canEdit: boolean }) {
  const router = useRouter();
  const [v, setV] = useState(vatNumber);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);
  return (
    <form
      method="post"
      className="mb-6"
      onSubmit={(e) => {
        e.preventDefault();
        setBusy(true);
        setSaved(false);
        void saveVatNumber({ vatNumber: v }).then((r) => {
          setBusy(false);
          if (r.error !== undefined) setError(r.error);
          else {
            setError('');
            setSaved(true);
            router.refresh();
          }
        });
      }}
    >
      <div className="mb-3 flex flex-col gap-1 text-xs text-fg-muted">
        <label htmlFor="vatset-vat-number">ДДС номер на фирмата</label>
        <input
          id="vatset-vat-number"
          className={`${inputClass} max-w-xs`}
          value={v}
          disabled={!canEdit}
          autoComplete="off"
          placeholder="BG…"
          aria-invalid={error ? true : undefined}
          onChange={(e) => setV(e.target.value)}
        />
      </div>
      <ErrorText>{error}</ErrorText>
      {saved ? (
        <p role="status" className="mb-2 text-sm text-positive">
          ДДС номерът е запазен.
        </p>
      ) : null}
      {canEdit ? (
        <Button inline type="submit" disabled={busy}>
          {busy ? 'Запис…' : 'Запази ДДС номера'}
        </Button>
      ) : null}
    </form>
  );
}
