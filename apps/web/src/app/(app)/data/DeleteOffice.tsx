'use client';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { Checkbox } from '@/components/Checkbox';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { Button, ErrorText, Field } from '@/components/ui';
import { askForDeletion, cancelDeletion } from './actions';

export function AskForDeletion({ office }: { office: string }) {
  const router = useRouter();
  const [password, setPassword] = useState('');
  const [handedOver, setHandedOver] = useState(false);
  const [error, setError] = useState('');

  async function ask() {
    setError('');
    const r = await askForDeletion({ password, handedOver });
    setPassword('');
    if (r.error) setError(r.error);
    router.refresh();
  }
  return (
    <div className="max-w-md">
      <Checkbox
        label="Всяка фирма е получила своите данни и знае, че тя ги пази за законовия срок"
        defaultChecked={false}
        onCheckedChange={setHandedOver}
      />
      <Field
        label="Вашата парола"
        id="delete-password"
        type="password"
        autoComplete="current-password"
        value={password}
        onChange={(e) => setPassword(e.target.value)}
      />
      <ErrorText>{error}</ErrorText>
      <ConfirmDialog
        trigger={
          <Button variant="danger" inline disabled={!handedOver || password === ''}>
            Поискай изтриване…
          </Button>
        }
        title={`Изтриване на „${office}“`}
        description="Кантората веднага става само за четене за всички. След 90 дни всички фирми, статии, документи и ведомости се изтриват завинаги. Дотогава можете да се откажете."
        confirmLabel="Поискай изтриване"
        typeToConfirm={office}
        onConfirm={() => void ask()}
      />
    </div>
  );
}

export function CancelDeletion() {
  const router = useRouter();
  const [error, setError] = useState('');
  return (
    <>
      <ErrorText>{error}</ErrorText>
      <Button
        inline
        onClick={() => {
          void cancelDeletion().then((r) => {
            setError(r.error ?? '');
            router.refresh();
          });
        }}
      >
        Откажи изтриването
      </Button>
    </>
  );
}
