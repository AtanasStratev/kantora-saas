'use client';
import { useRouter } from 'next/navigation';
import { useRef, useState, type FormEvent } from 'react';
import { Checkbox } from '@/components/Checkbox';
import { Button, ErrorText, Field, inputClass } from '@/components/ui';
import {
  createCostObject,
  createCounterparty,
  saveCounterpartySaft,
  setAccountNeed,
  setAccountUnit,
  setCostObjectActive,
  setCounterpartyActive,
} from '../analytics-actions';

export function NewCounterpartyForm() {
  const router = useRouter();
  const form = useRef<HTMLFormElement>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setBusy(true);
    setError('');
    const d = new FormData(e.currentTarget);
    const r = await createCounterparty({
      name: String(d.get('cp-name')),
      eik: String(d.get('cp-eik')),
      vatNumber: String(d.get('cp-vat')),
      country: String(d.get('cp-country')),
      address: String(d.get('cp-address')),
      city: String(d.get('cp-city')),
    });
    setBusy(false);
    if (r.error !== undefined) {
      setError(r.error);
      return;
    }
    form.current?.reset();
    form.current?.querySelector<HTMLInputElement>('#cp-name')?.focus();
    router.refresh();
  }

  return (
    <form method="post" ref={form} onSubmit={onSubmit} noValidate>
      <ErrorText>{error}</ErrorText>
      <Field label="Наименование" id="cp-name" required autoComplete="off" autoFocus />
      <Field
        label="ЕИК"
        id="cp-eik"
        inputMode="numeric"
        autoComplete="off"
        hint="9 цифри (13 за клон). Контролната цифра още не се проверява."
      />
      <Field label="ДДС номер" id="cp-vat" autoComplete="off" hint="Напр. BG и цифрите" />
      <Field
        label="Държава"
        id="cp-country"
        autoComplete="off"
        maxLength={2}
        hint="Код от 2 букви. Празно: по ДДС номера, иначе BG"
      />
      <Field label="Населено място" id="cp-city" autoComplete="off" hint="Задължително в SAF-T" />
      <Field label="Адрес" id="cp-address" autoComplete="off" hint="Улица и номер" />
      <Button type="submit" disabled={busy}>
        {busy ? 'Запис…' : 'Добави контрагент'}
      </Button>
    </form>
  );
}

export function NewCostObjectForm() {
  const router = useRouter();
  const form = useRef<HTMLFormElement>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setBusy(true);
    setError('');
    const d = new FormData(e.currentTarget);
    const r = await createCostObject({
      code: String(d.get('obj-code')),
      name: String(d.get('obj-name')),
    });
    setBusy(false);
    if (r.error !== undefined) {
      setError(r.error);
      return;
    }
    form.current?.reset();
    form.current?.querySelector<HTMLInputElement>('#obj-code')?.focus();
    router.refresh();
  }

  return (
    <form method="post" ref={form} onSubmit={onSubmit} noValidate>
      <ErrorText>{error}</ErrorText>
      <Field label="Код" id="obj-code" required autoComplete="off" autoFocus />
      <Field label="Наименование" id="obj-name" required autoComplete="off" />
      <Button type="submit" disabled={busy}>
        {busy ? 'Запис…' : 'Добави обект'}
      </Button>
    </form>
  );
}

/** A checkbox that saves on change (Space toggles it); errors are shown next to it. */
export function SavingCheckbox({
  label,
  checked,
  save,
}: {
  label: string;
  checked: boolean;
  save: (value: boolean) => Promise<{ error?: string | undefined }>;
}) {
  const router = useRouter();
  const [error, setError] = useState('');
  return (
    <span className="inline-flex items-center gap-2 [&>div]:mb-0">
      <Checkbox
        label={label}
        defaultChecked={checked}
        onCheckedChange={(v) => {
          setError('');
          void save(v).then((r) => {
            if (r.error) setError(r.error);
            else router.refresh();
          });
        }}
      />
      {error ? (
        <span role="alert" className="text-xs text-negative">
          {error}
        </span>
      ) : null}
    </span>
  );
}

export function CounterpartyActive({ id, active }: { id: string; active: boolean }) {
  return (
    <SavingCheckbox label="активен" checked={active} save={(v) => setCounterpartyActive(id, v)} />
  );
}

export function CostObjectActive({ id, active }: { id: string; active: boolean }) {
  return (
    <SavingCheckbox label="активен" checked={active} save={(v) => setCostObjectActive(id, v)} />
  );
}

export function AccountNeed({
  accountId,
  need,
  label,
  checked,
}: {
  accountId: string;
  need: 'counterparty' | 'document' | 'cost_object' | 'currency';
  label: string;
  checked: boolean;
}) {
  return (
    <SavingCheckbox
      label={label}
      checked={checked}
      save={(value) => setAccountNeed({ accountId, need, value })}
    />
  );
}

/** The unit of an account's quantities (ADR-0066): saved with Enter or when the field is left. */
export function AccountUnit({
  accountId,
  code,
  unit,
}: {
  accountId: string;
  code: string;
  unit: string | null;
}) {
  const router = useRouter();
  const [text, setText] = useState(unit ?? '');
  const [saved, setSaved] = useState(unit ?? '');
  const [error, setError] = useState('');
  async function save() {
    const v = text.trim();
    if (v === saved) return;
    setError('');
    const r = await setAccountUnit({ accountId, unit: v });
    if (r.error !== undefined) {
      setError(r.error);
      setText(saved);
      return;
    }
    setSaved(v);
    router.refresh();
  }
  return (
    <span className="inline-flex items-center gap-1">
      <span className="text-fg-muted" aria-hidden="true">
        кол-во в
      </span>
      <input
        aria-label={`Мярка за количествата по сметка ${code}`}
        placeholder="—"
        maxLength={20}
        className={`${inputClass} h-6 w-14 px-1 text-xs`}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onBlur={() => void save()}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            void save();
          }
        }}
      />
      {error ? (
        <span role="alert" className="text-negative">
          {error}
        </span>
      ) : null}
    </span>
  );
}

/** Населено място and "свързано лице" for SAF-T (S.AD.5, S.C.7; ADR-0057). */
export function CounterpartySaftForm({
  id,
  city,
  country,
  relatedParty,
}: {
  id: string;
  city: string | null;
  country: string;
  relatedParty: boolean;
}) {
  const router = useRouter();
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);
  const [related, setRelated] = useState(relatedParty);

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setBusy(true);
    setError('');
    setSaved(false);
    const d = new FormData(e.currentTarget);
    const r = await saveCounterpartySaft({
      id,
      city: String(d.get('cp-saft-city') ?? ''),
      country: String(d.get('cp-saft-country') ?? ''),
      relatedParty: related,
    });
    setBusy(false);
    if (r.error !== undefined) {
      setError(r.error);
      return;
    }
    setSaved(true);
    router.refresh();
  }

  return (
    <form method="post" onSubmit={onSubmit} noValidate className="max-w-md">
      <ErrorText>{error}</ErrorText>
      <Field
        label="Държава"
        id="cp-saft-country"
        defaultValue={country}
        autoComplete="off"
        maxLength={2}
        required
        hint="Код от 2 букви, напр. BG, DE, US"
      />
      <Field
        label="Населено място"
        id="cp-saft-city"
        defaultValue={city ?? ''}
        autoComplete="off"
        maxLength={35}
        hint="Задължително за всеки контрагент във файла"
      />
      <Checkbox label="Свързано лице" defaultChecked={relatedParty} onCheckedChange={setRelated} />
      <Button type="submit" disabled={busy}>
        {busy ? 'Запис…' : 'Запиши'}
      </Button>
      {saved ? (
        <span role="status" className="ml-2 text-sm text-positive">
          Записано.
        </span>
      ) : null}
    </form>
  );
}
