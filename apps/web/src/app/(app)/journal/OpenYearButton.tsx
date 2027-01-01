'use client';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { Button, ErrorText } from '@/components/ui';
import { addPreviousYear } from '../euro-actions';

/** Opens the year before the first one: a company created in 2027 still has 2026 to close. */
export function OpenYearButton({ year }: { year: number }) {
  const router = useRouter();
  const [error, setError] = useState('');
  async function run() {
    const r = await addPreviousYear(year);
    setError(r.error ?? '');
    router.refresh();
  }
  return (
    <span>
      <ConfirmDialog
        trigger={
          <Button inline variant="secondary">
            Отвори {year} г.
          </Button>
        }
        title={`Отваряне на ${year} г.`}
        description={`Добавят се 12-те месеца на ${year} г.${year <= 2025 ? ' (в лева)' : ''}, за да въведете или внесете салдата и статиите ѝ. После изберете месец с Alt+P. Отворена година не се премахва.`}
        confirmLabel="Отвори"
        onConfirm={() => void run()}
      />
      <ErrorText>{error}</ErrorText>
    </span>
  );
}
