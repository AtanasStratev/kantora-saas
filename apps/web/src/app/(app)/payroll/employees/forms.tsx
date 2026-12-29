'use client';
import { useRouter } from 'next/navigation';
import { useRef, useState, type FormEvent } from 'react';
import { Button, ErrorText, Field, inputClass } from '@/components/ui';
import {
  addContract,
  addEmployee,
  addTerm,
  endContract,
  saveEmployee,
  savePayrollSettings,
} from '../../payroll-actions';

const s = (d: FormData, k: string) => String(d.get(k) ?? '');

function useSubmit(
  run: (d: FormData) => Promise<{ error?: string | undefined; id?: string | undefined }>,
  after?: (id?: string) => void,
) {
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
    if (after) after(r.id);
    else {
      form.reset();
      router.refresh();
    }
  }
  return { error, busy, onSubmit };
}

function Select({
  id,
  label,
  options,
  defaultValue,
  onChange,
}: {
  id: string;
  label: string;
  options: [string, string][];
  defaultValue?: string;
  onChange?: (v: string) => void;
}) {
  return (
    <div className="mb-3 flex flex-col gap-1">
      <label htmlFor={id} className="text-xs text-fg-muted">
        {label}
      </label>
      <select
        id={id}
        name={id}
        className={inputClass}
        defaultValue={defaultValue}
        onChange={onChange ? (e) => onChange(e.target.value) : undefined}
      >
        {options.map(([v, l]) => (
          <option key={v} value={v}>
            {l}
          </option>
        ))}
      </select>
    </div>
  );
}

/** A new employee; the ЕГН/ЛНЧ, address and IBAN are encrypted on the server. */
export function NewEmployeeForm() {
  const router = useRouter();
  const f = useSubmit(
    (d) =>
      addEmployee({
        fullName: s(d, 'em-name'),
        idKind: s(d, 'em-kind') === 'lnch' ? 'lnch' : 'egn',
        personId: s(d, 'em-id'),
        birthDate: s(d, 'em-birth'),
        address: s(d, 'em-address'),
        iban: s(d, 'em-iban'),
      }),
    (id) => router.push(`/payroll/employees/${id}`),
  );
  return (
    <form method="post" onSubmit={f.onSubmit} noValidate aria-label="Нов служител">
      <ErrorText>{f.error}</ErrorText>
      <Field label="Име, презиме, фамилия" id="em-name" required autoComplete="off" autoFocus />
      <Select
        id="em-kind"
        label="Вид идентификатор"
        options={[
          ['egn', 'ЕГН'],
          ['lnch', 'ЛНЧ'],
        ]}
      />
      <Field
        label="ЕГН / ЛНЧ"
        id="em-id"
        required
        autoComplete="off"
        inputMode="numeric"
        maxLength={12}
        hint="Пази се криптиран. Проверява се само форматът (10 цифри)."
      />
      <Field
        label="Дата на раждане"
        id="em-birth"
        type="date"
        required
        hint="От нея зависят вноските за фонд „Пенсии“."
      />
      <Field label="Адрес" id="em-address" autoComplete="off" hint="Пази се криптиран." />
      <Field label="IBAN за заплатата" id="em-iban" autoComplete="off" spellCheck={false} />
      <Button type="submit" disabled={f.busy}>
        {f.busy ? 'Запис…' : 'Добави служител'}
      </Button>
    </form>
  );
}

export function EditEmployeeForm({
  e,
}: {
  e: {
    id: string;
    fullName: string;
    birthDate: string;
    address: string;
    iban: string | null;
    isActive: boolean;
  };
}) {
  const router = useRouter();
  const [saved, setSaved] = useState(false);
  const f = useSubmit(
    (d) =>
      saveEmployee({
        id: e.id,
        fullName: s(d, 'ee-name'),
        birthDate: s(d, 'ee-birth'),
        address: s(d, 'ee-address'),
        iban: s(d, 'ee-iban'),
        isActive: d.get('ee-active') === 'on',
      }),
    () => {
      setSaved(true);
      router.refresh();
    },
  );
  return (
    <form
      method="post"
      onSubmit={f.onSubmit}
      noValidate
      aria-label="Лични данни"
      onChange={() => setSaved(false)}
    >
      <ErrorText>{f.error}</ErrorText>
      <Field
        label="Име, презиме, фамилия"
        id="ee-name"
        defaultValue={e.fullName}
        autoComplete="off"
      />
      <Field label="Дата на раждане" id="ee-birth" type="date" defaultValue={e.birthDate} />
      <Field label="Адрес" id="ee-address" defaultValue={e.address} autoComplete="off" />
      <Field
        label="IBAN за заплатата"
        id="ee-iban"
        defaultValue={e.iban ?? ''}
        autoComplete="off"
        spellCheck={false}
      />
      <label className="mb-3 flex items-center gap-2 text-sm">
        <input type="checkbox" name="ee-active" defaultChecked={e.isActive} />
        Активен служител
      </label>
      <Button type="submit" disabled={f.busy} variant="secondary">
        {f.busy ? 'Запис…' : 'Запази личните данни'}
      </Button>
      {saved ? (
        <p role="status" className="mt-2 text-sm text-fg-muted">
          Записано.
        </p>
      ) : null}
    </form>
  );
}

function TermFields({ prefix }: { prefix: string }) {
  return (
    <>
      <Field label="Длъжност" id={`${prefix}-position`} autoComplete="off" />
      <Field
        label="Код по НКПД"
        id={`${prefix}-code`}
        autoComplete="off"
        inputMode="numeric"
        maxLength={8}
      />
      <Field
        label="Основна месечна заплата (€)"
        id={`${prefix}-salary`}
        autoComplete="off"
        inputMode="decimal"
        hint="Пази се криптирана."
      />
      <Field
        label="Работно време (часа на ден)"
        id={`${prefix}-hours`}
        defaultValue="8"
        inputMode="numeric"
        maxLength={1}
      />
      <Field
        label="Клас прослужено време (%)"
        id={`${prefix}-seniority`}
        autoComplete="off"
        inputMode="decimal"
        hint="Процент от основната заплата по договора (НСОРЗ, чл. 12). Празно = 0."
      />
    </>
  );
}

export function PayrollSettingsForm({
  value,
}: {
  value: { activityRow: number; kidDivision: string } | null;
}) {
  const router = useRouter();
  const [saved, setSaved] = useState(false);
  const f = useSubmit(
    async (d) => {
      setSaved(false);
      return savePayrollSettings({
        activityRow: s(d, 'ps-row'),
        kidDivision: s(d, 'ps-kid'),
      });
    },
    () => {
      setSaved(true);
      router.refresh();
    },
  );
  return (
    <form method="post" onSubmit={f.onSubmit} noValidate aria-label="Настройки за ТРЗ">
      <ErrorText>{f.error}</ErrorText>
      <Field
        label="Основна икономическа дейност (ред в закона за бюджета на ДОО)"
        id="ps-row"
        inputMode="numeric"
        maxLength={3}
        defaultValue={value ? String(value.activityRow) : ''}
        hint="Номерът на реда в приложение № 1. Определя минималния осигурителен доход."
      />
      <Field
        label="Код по КИД-2025 (раздел, 2 цифри)"
        id="ps-kid"
        inputMode="numeric"
        maxLength={2}
        defaultValue={value?.kidDivision ?? ''}
        hint="Определя вноската за трудова злополука."
      />
      {saved ? (
        <p role="status" className="mb-2 text-sm">
          Записано.
        </p>
      ) : null}
      <Button type="submit" disabled={f.busy} variant="secondary">
        {f.busy ? 'Запис…' : 'Запиши настройките'}
      </Button>
    </form>
  );
}

export function NewContractForm({ employeeId }: { employeeId: string }) {
  const router = useRouter();
  const [kind, setKind] = useState<'labor' | 'civil'>('labor');
  const form = useRef<HTMLFormElement>(null);
  const f = useSubmit(
    (d) =>
      addContract({
        employeeId,
        kind,
        number: s(d, 'nc-number'),
        signedOn: s(d, 'nc-signed'),
        startDate: s(d, 'nc-start'),
        endDate: s(d, 'nc-end'),
        term: {
          positionName: s(d, 'nc-position'),
          positionCode: s(d, 'nc-code'),
          salary: s(d, 'nc-salary'),
          hoursPerDay: s(d, 'nc-hours'),
          seniorityPercent: s(d, 'nc-seniority'),
        },
        subject: s(d, 'nc-subject'),
        amount: s(d, 'nc-amount'),
      }),
    () => {
      form.current?.reset();
      setKind('labor');
      router.refresh();
    },
  );
  return (
    <form method="post" ref={form} onSubmit={f.onSubmit} noValidate aria-label="Нов договор">
      <ErrorText>{f.error}</ErrorText>
      <Select
        id="nc-kind"
        label="Вид договор"
        options={[
          ['labor', 'Трудов договор'],
          ['civil', 'Граждански договор'],
        ]}
        onChange={(v) => setKind(v === 'civil' ? 'civil' : 'labor')}
      />
      <Field label="Номер" id="nc-number" autoComplete="off" />
      <Field label="Сключен на" id="nc-signed" type="date" />
      <Field label="Начало" id="nc-start" type="date" />
      <Field label="Край (празно при безсрочен)" id="nc-end" type="date" />
      {kind === 'labor' ? (
        <TermFields prefix="nc" />
      ) : (
        <>
          <Field label="Какво се възлага" id="nc-subject" autoComplete="off" />
          <Field
            label="Възнаграждение (€)"
            id="nc-amount"
            autoComplete="off"
            inputMode="decimal"
            hint="Пази се криптирано."
          />
        </>
      )}
      <Button type="submit" disabled={f.busy}>
        {f.busy ? 'Запис…' : 'Добави договор'}
      </Button>
    </form>
  );
}

export function NewTermForm({ contractId }: { contractId: string }) {
  const prefix = `nt-${contractId.slice(0, 8)}`;
  const f = useSubmit((d) =>
    addTerm({
      contractId,
      validFrom: s(d, `${prefix}-from`),
      agreementNo: s(d, `${prefix}-no`),
      positionName: s(d, `${prefix}-position`),
      positionCode: s(d, `${prefix}-code`),
      salary: s(d, `${prefix}-salary`),
      hoursPerDay: s(d, `${prefix}-hours`),
      seniorityPercent: s(d, `${prefix}-seniority`),
    }),
  );
  return (
    <form method="post" onSubmit={f.onSubmit} noValidate aria-label="Допълнително споразумение">
      <ErrorText>{f.error}</ErrorText>
      <Field label="В сила от" id={`${prefix}-from`} type="date" />
      <Field label="Номер на споразумението" id={`${prefix}-no`} autoComplete="off" />
      <TermFields prefix={prefix} />
      <Button type="submit" disabled={f.busy} variant="secondary">
        {f.busy ? 'Запис…' : 'Добави споразумение'}
      </Button>
    </form>
  );
}

export function EndContractForm({ contractId }: { contractId: string }) {
  const prefix = `ec-${contractId.slice(0, 8)}`;
  const f = useSubmit((d) =>
    endContract({ contractId, date: s(d, `${prefix}-date`), basis: s(d, `${prefix}-basis`) }),
  );
  return (
    <form method="post" onSubmit={f.onSubmit} noValidate aria-label="Прекратяване на договора">
      <ErrorText>{f.error}</ErrorText>
      <Field label="Прекратен на" id={`${prefix}-date`} type="date" />
      <Field
        label="Основание"
        id={`${prefix}-basis`}
        autoComplete="off"
        hint="Напр. чл. 325, ал. 1, т. 1 КТ."
      />
      <Button type="submit" disabled={f.busy} variant="danger">
        {f.busy ? 'Запис…' : 'Прекрати договора'}
      </Button>
    </form>
  );
}
