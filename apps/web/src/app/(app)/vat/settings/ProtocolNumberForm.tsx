'use client';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { Button, ErrorText, Field } from '@/components/ui';
import { saveNextProtocolNumber } from '../../vat-actions';

/** The first number of the protocols by чл. 117; fixed once the numbering has started. */
export function ProtocolNumberForm({
  next,
  started,
  canEdit,
}: {
  next: string;
  started: boolean;
  canEdit: boolean;
}) {
  const router = useRouter();
  const [v, setV] = useState(next);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  if (started || !canEdit) {
    return (
      <p className="text-sm">
        Следващият протокол е № {next.padStart(10, '0')}.{' '}
        {started
          ? 'Номерацията е започнала и не се променя: номерата са без пропуски (ППЗДДС, чл. 80).'
          : 'Първият номер се определя от главния счетоводител.'}
      </p>
    );
  }
  return (
    <form
      method="post"
      className="max-w-xs"
      onSubmit={(e) => {
        e.preventDefault();
        setSaved(false);
        void saveNextProtocolNumber({ next: v }).then((r) => {
          setError(r.error ?? '');
          if (r.error === undefined) {
            setSaved(true);
            router.refresh();
          }
        });
      }}
    >
      <Field
        id="vatset-protocol"
        label="Номер на първия протокол"
        hint="Ако фирмата вече е издавала протоколи с друга програма, въведете следващия номер. След първия протокол тук номерът не се променя."
        inputMode="numeric"
        value={v}
        maxLength={10}
        onChange={(e) => setV(e.target.value)}
      />
      <ErrorText>{error}</ErrorText>
      {saved ? (
        <p role="status" className="mb-2 text-sm text-positive">
          Номерът е запазен.
        </p>
      ) : null}
      <Button inline type="submit">
        Запази номера
      </Button>
    </form>
  );
}
