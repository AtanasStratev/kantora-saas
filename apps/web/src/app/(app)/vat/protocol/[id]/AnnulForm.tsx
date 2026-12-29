'use client';
import { formatDate, parseQuickDate, type PeriodContext } from '@kantora/domain';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { Button, ErrorText, Field } from '@/components/ui';
import { annulProtocol } from '../../../vat-actions';

/** Annulment (чл. 117а ЗДДС). It cannot be undone, so it asks for the reason and the number. */
export function AnnulForm({
  documentId,
  number,
  period,
  defaultDate,
}: {
  documentId: string;
  number: string;
  period: PeriodContext;
  defaultDate: string;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [dateText, setDateText] = useState(formatDate(defaultDate));
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  if (!open) {
    return (
      <Button inline variant="danger" onClick={() => setOpen(true)}>
        Анулирай протокола
      </Button>
    );
  }
  return (
    <form
      method="post"
      className="max-w-lg rounded border border-line p-4"
      onSubmit={(e) => {
        e.preventDefault();
        const date = parseQuickDate(dateText, period);
        if (!date.ok) return setError(date.error);
        setBusy(true);
        setError('');
        void annulProtocol({ documentId, annulledOn: date.value, reason }).then((r) => {
          setBusy(false);
          if (r.error !== undefined) setError([r.error, ...(r.problems ?? [])].join(' '));
          else router.refresh();
        });
      }}
    >
      <p className="mb-3">
        Анулирането на протокол № {number} не може да се отмени. Статиите му се сторнират, а номерът
        остава зает. Ако доставката е истинска, след това съставете нов протокол.
      </p>
      <Field
        id="annul-date"
        label="Дата на анулиране"
        value={dateText}
        autoFocus
        onChange={(e) => setDateText(e.target.value)}
      />
      <Field
        id="annul-reason"
        label="Основание за анулирането"
        value={reason}
        maxLength={500}
        required
        onChange={(e) => setReason(e.target.value)}
      />
      <ErrorText>{error}</ErrorText>
      <div className="flex gap-3">
        <Button inline variant="danger" type="submit" disabled={busy}>
          {busy ? 'Анулиране…' : 'Анулирай окончателно'}
        </Button>
        <Button inline variant="secondary" type="button" onClick={() => setOpen(false)}>
          Отказ
        </Button>
      </div>
    </form>
  );
}
