'use client';
import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { Button, ErrorText, Field } from '@/components/ui';
import { addCivilPaymentEntry, removeCivilPayment } from '../../payroll-actions';

/** A payment under a civil contract (ADR-0048). */
export function NewCivilPaymentForm({ contractId }: { contractId: string }) {
  const router = useRouter();
  const p = `cp-${contractId.slice(0, 8)}`;
  const [elsewhere, setElsewhere] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const d = new FormData(form);
    const s = (k: string) => String(d.get(`${p}-${k}`) ?? '');
    setBusy(true);
    setError('');
    const r = await addCivilPaymentEntry({
      contractId,
      paidOn: s('date'),
      amount: s('amount'),
      insuredElsewhere: elsewhere,
      otherInsurableIncome: elsewhere ? s('other') : '',
      selfInsuredDeclared: d.get(`${p}-self`) === 'on',
      withholdQ4: d.get(`${p}-q4`) === 'on',
      documentNo: s('doc'),
    });
    setBusy(false);
    if (r.error !== undefined) {
      setError(r.error);
      return;
    }
    form.reset();
    setElsewhere(false);
    router.refresh();
  }
  return (
    <form method="post" onSubmit={onSubmit} noValidate aria-label="Ново плащане">
      <ErrorText>{error}</ErrorText>
      <Field label="Дата на плащането" id={`${p}-date`} type="date" />
      <Field label="Брутна сума (€)" id={`${p}-amount`} inputMode="decimal" autoComplete="off" />
      <Field label="Документ (по желание)" id={`${p}-doc`} autoComplete="off" />
      <div className="mb-2 flex items-start gap-2">
        <input
          id={`${p}-else`}
          type="checkbox"
          className="mt-1"
          checked={elsewhere}
          onChange={(e) => setElsewhere(e.target.checked)}
        />
        <label htmlFor={`${p}-else`} className="text-sm">
          Осигурен на друго основание през месеца (КСО, чл. 4, ал. 3, т. 6)
        </label>
      </div>
      {elsewhere ? (
        <Field
          label="Друг осигурителен доход за месеца (€, по желание)"
          id={`${p}-other`}
          inputMode="decimal"
          autoComplete="off"
          hint="За тавана на максималния осигурителен доход (КСО, чл. 6, ал. 11)."
        />
      ) : null}
      <div className="mb-2 flex items-start gap-2">
        <input id={`${p}-self`} name={`${p}-self`} type="checkbox" className="mt-1" />
        <label htmlFor={`${p}-self`} className="text-sm">
          Декларирал е, че е самоосигуряващо се лице: данъкът не се удържа (ЗДДФЛ, чл. 43, ал. 5)
        </label>
      </div>
      <div className="mb-3 flex items-start gap-2">
        <input id={`${p}-q4`} name={`${p}-q4`} type="checkbox" className="mt-1" />
        <label htmlFor={`${p}-q4`} className="text-sm">
          Писмено желае удържане на данък през четвъртото тримесечие (ЗДДФЛ, чл. 65, ал. 13)
        </label>
      </div>
      <Button type="submit" disabled={busy} variant="secondary">
        {busy ? 'Запис…' : 'Добави плащането'}
      </Button>
    </form>
  );
}

export function DeleteCivilPaymentButton({ id, label }: { id: string; label: string }) {
  const router = useRouter();
  const [error, setError] = useState('');
  return (
    <span>
      <ConfirmDialog
        trigger={
          <Button inline variant="secondary" aria-label={`Изтрий: ${label}`}>
            Изтрий…
          </Button>
        }
        title={`Изтриване: ${label}`}
        description="Плащането изчезва от списъка и от изчислението за месеца. Записът остава в одита."
        confirmLabel="Изтрий"
        onConfirm={() =>
          void removeCivilPayment(id).then((r) => {
            if (r.error !== undefined) setError(r.error);
            router.refresh();
          })
        }
      />
      <ErrorText>{error}</ErrorText>
    </span>
  );
}
