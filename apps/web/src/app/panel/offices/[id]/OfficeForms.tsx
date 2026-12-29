'use client';
import { useRouter } from 'next/navigation';
import { useState, type FormEvent, type ReactNode } from 'react';
import { AmountInput } from '@/components/AmountInput';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { DateInput } from '@/components/DateInput';
import { Button, ErrorText, Field } from '@/components/ui';
import { annulPayment, recordPayment, resetOwner, setTerm, suspendOffice } from './actions';

type Result = { error?: string; done?: string };

/** One action: its error or result under the form, and fresh fields after it worked. */
function useAction() {
  const router = useRouter();
  const [state, setState] = useState<Result>({});
  const [busy, setBusy] = useState(false);
  const [version, setVersion] = useState(0);
  async function run(action: () => Promise<Result>) {
    setBusy(true);
    setState({});
    const r = await action();
    setBusy(false);
    setState(r);
    if (!r.error) setVersion((v) => v + 1);
    router.refresh();
  }
  return { state, busy, version, run };
}

function Outcome({ state }: { state: Result }) {
  return (
    <>
      <ErrorText>{state.error}</ErrorText>
      <p role="status" className={state.done ? 'mb-3 text-sm text-positive' : ''}>
        {state.done}
      </p>
    </>
  );
}

const thisMonth = () => {
  const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Sofia' }).format(new Date());
  return { year: Number(today.slice(0, 4)), month: Number(today.slice(5, 7)), today };
};
const text = (form: HTMLFormElement, name: string) => String(new FormData(form).get(name) ?? '');

function Form({
  onSubmit,
  children,
}: {
  onSubmit: (form: HTMLFormElement) => void;
  children: ReactNode;
}) {
  return (
    <form
      method="post"
      noValidate
      onSubmit={(e: FormEvent<HTMLFormElement>) => {
        e.preventDefault();
        onSubmit(e.currentTarget);
      }}
    >
      {children}
    </form>
  );
}

export function PaymentForm({ officeId }: { officeId: string }) {
  const { state, busy, version, run } = useAction();
  const [paidOn, setPaidOn] = useState<string | null>(null);
  const [amount, setAmount] = useState<string | null>(null);
  const [until, setUntil] = useState<string | null>(null);
  return (
    <Form
      key={version}
      onSubmit={(f) =>
        void run(async () => {
          const r = await recordPayment({
            officeId,
            paidOn,
            amount,
            until,
            note: text(f, 'pay-note'),
          });
          if (!r.error) {
            setPaidOn(null);
            setAmount(null);
            setUntil(null);
          }
          return r;
        })
      }
    >
      <Outcome state={state} />
      <DateInput label="Платено на" period={thisMonth()} onValue={setPaidOn} />
      <AmountInput label="Сума, EUR" onValue={setAmount} />
      <DateInput label="Платено до (последен ден)" period={thisMonth()} onValue={setUntil} />
      <Field
        label="Бележка"
        id="pay-note"
        maxLength={200}
        hint="Например номер на фактура. Вижда я и собственикът на кантората."
      />
      <Button type="submit" inline disabled={busy}>
        Запиши плащането
      </Button>
    </Form>
  );
}

export function TermForm({ officeId }: { officeId: string }) {
  const { state, busy, version, run } = useAction();
  const [until, setUntil] = useState<string | null>(null);
  return (
    <Form
      key={version}
      onSubmit={(f) =>
        void run(async () => {
          const r = await setTerm({ officeId, until, reason: text(f, 'term-reason') });
          if (!r.error) setUntil(null);
          return r;
        })
      }
    >
      <Outcome state={state} />
      <DateInput label="Нов срок (последен ден)" period={thisMonth()} onValue={setUntil} />
      <Field label="Причина" id="term-reason" maxLength={200} hint="Остава в журнала на панела." />
      <Button type="submit" inline disabled={busy}>
        Смени срока
      </Button>
    </Form>
  );
}

export function SuspendForm({
  officeId,
  office,
  suspended,
}: {
  officeId: string;
  office: string;
  suspended: boolean;
}) {
  const { state, busy, run } = useAction();
  const [reason, setReason] = useState('');
  return (
    <>
      <Outcome state={state} />
      <Field
        label="Причина"
        id="suspend-reason"
        maxLength={200}
        value={reason}
        onChange={(e) => setReason(e.target.value)}
        hint="Остава в журнала на панела."
      />
      <ConfirmDialog
        trigger={
          <Button
            inline
            variant={suspended ? 'primary' : 'danger'}
            disabled={busy || reason.trim() === ''}
          >
            {suspended ? 'Пусни отново…' : 'Спри…'}
          </Button>
        }
        title={suspended ? `Пускане на „${office}“` : `Спиране на „${office}“`}
        description={
          suspended
            ? 'Кантората отново ще може да записва, ако срокът ѝ не е изтекъл.'
            : 'Веднага става само за четене за всички в кантората, без 14-те дни предупреждение. Справките и експортът остават.'
        }
        confirmLabel={suspended ? 'Пусни отново' : 'Спри кантората'}
        askPassword
        onConfirm={(password) =>
          void run(() => suspendOffice({ officeId, suspend: !suspended, reason, password }))
        }
      />
    </>
  );
}

export function ResetOwner({ officeId }: { officeId: string }) {
  const { state, busy, run } = useAction();
  const [email, setEmail] = useState('');
  const [checked, setChecked] = useState('');
  return (
    <>
      <p className="mb-3 text-sm text-fg-muted">
        Само след проверка на самоличността: за собственик или за човек, който работи в няколко
        кантори. Защитата на останалите нулира собственикът им, от „Екип“.
      </p>
      <Outcome state={state} />
      <Field
        label="Имейл, с който влиза"
        id="reset-email"
        type="email"
        autoComplete="off"
        value={email}
        onChange={(e) => setEmail(e.target.value)}
      />
      <Field
        label="Как е проверена самоличността"
        id="reset-checked"
        maxLength={200}
        value={checked}
        onChange={(e) => setChecked(e.target.value)}
        hint="Без ЕГН и номера на документи. Остава в журнала на панела."
      />
      <ConfirmDialog
        trigger={
          <Button
            inline
            variant="danger"
            disabled={busy || email.trim() === '' || checked.trim() === ''}
          >
            Нулирай защитата…
          </Button>
        }
        title="Нулиране на защитата"
        description={`${email.trim()} излиза отвсякъде, старата парола спира да важи и на този имейл отива връзка за нова.`}
        confirmLabel="Нулирай защитата"
        askPassword
        onConfirm={(password) => void run(() => resetOwner({ officeId, email, checked, password }))}
      />
    </>
  );
}

export function AnnulPayment({ officeId, paymentId }: { officeId: string; paymentId: string }) {
  const { state, busy, run } = useAction();
  const [open, setOpen] = useState(false);
  if (!open) {
    return (
      <button type="button" className="text-accent underline" onClick={() => setOpen(true)}>
        Анулирай…
      </button>
    );
  }
  return (
    <Form
      onSubmit={(f) =>
        void run(() => annulPayment({ officeId, paymentId, reason: text(f, `annul-${paymentId}`) }))
      }
    >
      <Outcome state={state} />
      <Field
        label="Причина"
        id={`annul-${paymentId}`}
        maxLength={200}
        autoFocus
        hint="Вижда я и собственикът. Срокът не се връща сам: сменете го отделно."
      />
      <Button type="submit" inline variant="danger" disabled={busy}>
        Анулирай плащането
      </Button>{' '}
      <Button type="button" inline variant="secondary" onClick={() => setOpen(false)}>
        Отказ
      </Button>
    </Form>
  );
}
