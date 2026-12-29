'use client';
import { useRouter } from 'next/navigation';
import { useRef, useState, type FormEvent } from 'react';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { Button, ErrorText, Field, inputClass } from '@/components/ui';
import {
  addAbsenceEntry,
  removeAbsence,
  saveAnnualLeave,
  saveEntitlement,
} from '../../payroll-actions';

/** Leave and sick days of a labour contract (ADR-0047). */
const s = (d: FormData, k: string) => String(d.get(k) ?? '');

function useForm(run: (d: FormData) => Promise<{ error?: string | undefined }>) {
  const router = useRouter();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    setBusy(true);
    setError('');
    const r = await run(new FormData(form));
    setBusy(false);
    if (r.error !== undefined) {
      setError(r.error);
      return;
    }
    form.reset();
    router.refresh();
  }
  return { error, busy, onSubmit };
}

export function NewAbsenceForm({ contractId }: { contractId: string }) {
  const p = `ab-${contractId.slice(0, 8)}`;
  const [kind, setKind] = useState('paid_leave');
  const select = useRef<HTMLSelectElement>(null);
  const f = useForm((d) =>
    addAbsenceEntry({
      contractId,
      kind,
      from: s(d, `${p}-from`),
      to: s(d, `${p}-to`),
      continuesPrevious: d.get(`${p}-cont`) === 'on',
      documentNo: s(d, `${p}-doc`),
    }),
  );
  return (
    <form method="post" onSubmit={f.onSubmit} noValidate aria-label="Ново отсъствие">
      <ErrorText>{f.error}</ErrorText>
      <div className="mb-3 flex flex-col gap-1">
        <label htmlFor={`${p}-kind`} className="text-xs text-fg-muted">
          Вид
        </label>
        <select
          ref={select}
          id={`${p}-kind`}
          className={inputClass}
          value={kind}
          onChange={(e) => setKind(e.target.value)}
        >
          <option value="paid_leave">Платен годишен отпуск</option>
          <option value="sick">Болничен</option>
          <option value="unpaid_own">Неплатен отпуск по желание на служителя</option>
          <option value="unpaid_employer">Неплатен отпуск по чл. 167а КТ или престой</option>
        </select>
      </div>
      <Field label="От" id={`${p}-from`} type="date" />
      <Field label="До (включително)" id={`${p}-to`} type="date" />
      {kind === 'sick' ? (
        <>
          <Field label="Номер на болничния лист" id={`${p}-doc`} autoComplete="off" />
          <div className="mb-3 flex items-center gap-2">
            <input id={`${p}-cont`} name={`${p}-cont`} type="checkbox" />
            <label htmlFor={`${p}-cont`} className="text-sm">
              Продължение на предишен болничен (без дни за сметка на работодателя)
            </label>
          </div>
        </>
      ) : (
        <Field label="Номер на заповедта (по желание)" id={`${p}-doc`} autoComplete="off" />
      )}
      <Button type="submit" disabled={f.busy} variant="secondary">
        {f.busy ? 'Запис…' : 'Добави отсъствието'}
      </Button>
    </form>
  );
}

export function DeleteAbsenceButton({ id, label }: { id: string; label: string }) {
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
        description="Отсъствието изчезва от регистъра и от изчисленията. Записът остава в одита."
        confirmLabel="Изтрий"
        onConfirm={() =>
          void removeAbsence(id).then((r) => {
            if (r.error !== undefined) setError(r.error);
            router.refresh();
          })
        }
      />
      <ErrorText>{error}</ErrorText>
    </span>
  );
}

export function AnnualLeaveForm({
  contractId,
  value,
}: {
  contractId: string;
  value: number | null;
}) {
  const p = `al-${contractId.slice(0, 8)}`;
  const f = useForm((d) => saveAnnualLeave({ contractId, days: s(d, `${p}-days`) }));
  return (
    <form method="post" onSubmit={f.onSubmit} noValidate aria-label="Годишен отпуск по договора">
      <ErrorText>{f.error}</ErrorText>
      <Field
        label="Платен годишен отпуск по договора (работни дни за година)"
        id={`${p}-days`}
        inputMode="numeric"
        maxLength={3}
        defaultValue={value === null ? '' : String(value)}
        hint="Празно = минимумът по КТ, чл. 155, ал. 4."
      />
      <Button type="submit" disabled={f.busy} variant="secondary">
        Запиши
      </Button>
    </form>
  );
}

export function EntitlementForm({ contractId }: { contractId: string }) {
  const p = `le-${contractId.slice(0, 8)}`;
  const f = useForm((d) =>
    saveEntitlement({
      contractId,
      year: s(d, `${p}-year`),
      days: s(d, `${p}-days`),
      basis: s(d, `${p}-basis`),
    }),
  );
  return (
    <form method="post" onSubmit={f.onSubmit} noValidate aria-label="Полагаем отпуск за година">
      <ErrorText>{f.error}</ErrorText>
      <Field label="Година" id={`${p}-year`} inputMode="numeric" maxLength={4} />
      <Field label="Полагаеми дни" id={`${p}-days`} inputMode="numeric" maxLength={3} />
      <Field
        label="Основание"
        id={`${p}-basis`}
        autoComplete="off"
        hint="Напр. НРВПО, чл. 33 (пропорционално на месеците) или остатък от години преди 2026 г."
      />
      <Button type="submit" disabled={f.busy} variant="secondary">
        Запиши
      </Button>
    </form>
  );
}
