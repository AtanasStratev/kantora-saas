'use client';
import { useRouter } from 'next/navigation';
import { useState, type FormEvent, type ReactNode } from 'react';
import { enrollment, TotpEnrollment, type Enrollment } from '@/components/TotpEnrollment';
import { Button, ErrorText, Field } from '@/components/ui';
import { authClient, authErrorMessage } from '@/lib/auth-client';
import { beginNewPhone, confirmNewPhone } from './actions';

function Panel({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="rounded border border-line bg-surface-raised p-4">
      <h2 className="mb-2 font-semibold">{title}</h2>
      {children}
    </section>
  );
}
const Done = ({ children }: { children: ReactNode }) => (
  <p role="status" className="mb-3 text-sm text-positive">
    {children}
  </p>
);
const value = (e: FormEvent<HTMLFormElement>, name: string) =>
  String(new FormData(e.currentTarget).get(name) ?? '');

export function ChangePassword() {
  const router = useRouter();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const newPassword = value(e, 'new-password');
    setDone(false);
    if (newPassword !== value(e, 'new-password2')) {
      setError('Двете нови пароли не съвпадат.');
      return;
    }
    setError('');
    setBusy(true);
    const { error } = await authClient.changePassword({
      currentPassword: value(e, 'current-password'),
      newPassword,
      revokeOtherSessions: true,
    });
    setBusy(false);
    if (error) {
      setError(authErrorMessage(error));
      return;
    }
    form.reset();
    setDone(true);
    router.refresh();
  }

  return (
    <Panel title="Смяна на парола">
      <form method="post" onSubmit={onSubmit} noValidate>
        <ErrorText>{error}</ErrorText>
        {done ? <Done>Паролата е сменена. Другите устройства излязоха.</Done> : null}
        <Field
          label="Сегашна парола"
          id="current-password"
          type="password"
          autoComplete="current-password"
          required
        />
        <Field
          label="Нова парола"
          id="new-password"
          type="password"
          autoComplete="new-password"
          required
          hint="Поне 12 символа, без вашето име и имейл."
        />
        <Field
          label="Повторете новата парола"
          id="new-password2"
          type="password"
          autoComplete="new-password"
          required
        />
        <Button type="submit" disabled={busy}>
          {busy ? 'Смяна…' : 'Смени паролата'}
        </Button>
      </form>
    </Panel>
  );
}

export function NewPhone() {
  const router = useRouter();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [step, setStep] = useState<Enrollment | null>(null);

  async function start(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setBusy(true);
    setDone(false);
    setError('');
    const r = await beginNewPhone({
      password: value(e, 'phone-password'),
      code: value(e, 'old-code').trim(),
    });
    if ('error' in r) setError(r.error);
    else setStep(await enrollment(r.uri, r.backupCodes));
    setBusy(false);
  }

  async function finish(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setBusy(true);
    setError('');
    const r = await confirmNewPhone(value(e, 'code'));
    setBusy(false);
    if (r.error) {
      setError(r.error);
      return;
    }
    setStep(null);
    setDone(true);
    router.refresh();
  }

  return (
    <Panel title="Нов телефон за кодовете">
      {step ? (
        <form method="post" onSubmit={finish} noValidate>
          <ErrorText>{error}</ErrorText>
          <TotpEnrollment value={step} />
          <Button type="submit" disabled={busy}>
            {busy ? 'Проверка…' : 'Премести на този телефон'}
          </Button>
          <Button
            type="button"
            variant="ghost"
            onClick={() => {
              setStep(null);
              setError('');
            }}
          >
            Откажи, остава старият телефон
          </Button>
        </form>
      ) : (
        <form method="post" onSubmit={start} noValidate>
          <ErrorText>{error}</ErrorText>
          {done ? <Done>Кодовете са на новия телефон. Старите кодове вече не работят.</Done> : null}
          <Field
            label="Парола"
            id="phone-password"
            type="password"
            autoComplete="current-password"
            required
          />
          <Field
            label="Код от стария телефон или резервен код"
            id="old-code"
            autoComplete="one-time-code"
            required
            hint="Старият телефон работи, докато не потвърдите новия."
          />
          <Button type="submit" disabled={busy}>
            {busy ? 'Проверка…' : 'Продължи'}
          </Button>
        </form>
      )}
    </Panel>
  );
}
