'use client';
import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import { enrollment, TotpEnrollment, type Enrollment } from '@/components/TotpEnrollment';
import { Button, ErrorText, Field } from '@/components/ui';
import { authClient, authErrorMessage } from '@/lib/auth-client';

export function SetupForm({ next }: { next: string }) {
  const router = useRouter();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [step, setStep] = useState<Enrollment | null>(null);

  async function start(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setBusy(true);
    setError('');
    const password = String(new FormData(e.currentTarget).get('password'));
    const { data, error } = await authClient.twoFactor.enable({ password });
    if (error || !data || !('totpURI' in data)) {
      setBusy(false);
      setError(authErrorMessage(error ?? {}));
      return;
    }
    setStep(await enrollment(data.totpURI, data.backupCodes));
    setBusy(false);
  }

  async function confirm(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setBusy(true);
    setError('');
    const code = String(new FormData(e.currentTarget).get('code')).replace(/\s/g, '');
    const { error } = await authClient.twoFactor.verifyTotp({ code });
    setBusy(false);
    if (error) {
      setError(authErrorMessage(error));
      return;
    }
    router.push(next);
    router.refresh();
  }

  if (!step) {
    return (
      <form method="post" onSubmit={start} noValidate>
        <ErrorText>{error}</ErrorText>
        <Field
          label="Потвърдете паролата си"
          id="password"
          type="password"
          autoComplete="current-password"
          required
          autoFocus
        />
        <Button type="submit" disabled={busy}>
          {busy ? 'Подготовка…' : 'Продължи'}
        </Button>
      </form>
    );
  }

  return (
    <form method="post" onSubmit={confirm} noValidate>
      <ErrorText>{error}</ErrorText>
      <TotpEnrollment value={step} />
      <Button type="submit" disabled={busy}>
        {busy ? 'Проверка…' : 'Включи защитата'}
      </Button>
    </form>
  );
}
