'use client';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { Button } from '@/components/ui';
import { removeStatement } from '../../../bank-import-actions';

export function RemoveStatement({ id }: { id: string }) {
  const router = useRouter();
  const [error, setError] = useState('');
  return (
    <span className="inline-flex items-center gap-2">
      <ConfirmDialog
        trigger={
          <Button inline variant="danger">
            Премахни извлечението
          </Button>
        }
        title="Премахване на извлечението"
        description="Редовете му не са осчетоводени, затова книгите не се променят. Файлът може да се внесе отново."
        confirmLabel="Премахни"
        onConfirm={() => {
          void removeStatement(id).then((r) => {
            if (r.error) setError(r.error);
            else router.push('/bank');
          });
        }}
      />
      {error ? (
        <span role="alert" className="text-sm text-negative">
          {error}
        </span>
      ) : null}
    </span>
  );
}
