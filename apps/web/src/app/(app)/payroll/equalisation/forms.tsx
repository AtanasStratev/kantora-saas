'use client';
import type { EqualisationInput } from '@kantora/domain';
import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { Button, ErrorText, Field, inputClass } from '@/components/ui';
import {
  approveEqualisation,
  calculateEqualisation,
  deleteEqualisationDraft,
  saveEqualisationData,
} from '../../payroll-actions';

type Problem = { employee: string; error: string };
const MONEY: [keyof EqualisationInput, string, string?][] = [
  [
    'otherEmployerBase',
    'Данъчна основа при друг работодател (€)',
    'По служебна бележка по чл. 45 ЗДДФЛ.',
  ],
  ['otherEmployerTax', 'Удържан данък при друг работодател (€)'],
  [
    'voluntaryPension',
    'Доброволно пенсионно осигуряване (€)',
    'Само удържаните от работодателя (чл. 19).',
  ],
  [
    'voluntaryHealthLife',
    'Доброволно здравно осигуряване и „Живот“ (€)',
    'Само удържаните от работодателя (чл. 19).',
  ],
  ['retirementContributions', 'Вноски за осигурителен стаж по чл. 9а КСО (€)', 'Чл. 20 ЗДДФЛ.'],
  ['donationsGeneral', 'Дарения по чл. 22, ал. 1, т. 1 (€)', 'Само удържаните от работодателя.'],
  ['donationsCulture', 'Дарения за културата (€)'],
  ['donationsHealthFund', 'Дарения за НЗОК / Център за асистирана репродукция (€)'],
];

/** What one person gave for the year (чл. 49, ал. 2–4 ЗДДФЛ). */
export function EqualisationInputForm({
  year,
  employeeId,
  name,
  input,
  canEdit,
}: {
  year: number;
  employeeId: string;
  name: string;
  input: EqualisationInput;
  canEdit: boolean;
}) {
  const router = useRouter();
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);
  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const text = (k: string) =>
      String(f.get(`eq-${k}`) ?? '')
        .trim()
        .replace(',', '.');
    const data = {
      ...Object.fromEntries(MONEY.map(([k]) => [k, text(k)])),
      disability: f.get('eq-disability') === 'on',
      children: Number(f.get('eq-children') ?? 0),
      disabledChildren: Number(text('disabledChildren') || 0),
      documentsOn: text('documentsOn'),
      publicDebtsDeclared: f.get('eq-publicDebtsDeclared') === 'on',
    } as EqualisationInput;
    setBusy(true);
    setSaved(false);
    const r = await saveEqualisationData({ year, employeeId, data });
    setBusy(false);
    if (r.error !== undefined) setError(r.error);
    else {
      setError('');
      setSaved(true);
      router.refresh();
    }
  }
  return (
    <form
      method="post"
      onSubmit={onSubmit}
      noValidate
      aria-label={`Данни за изравняването: ${name}`}
      className="mb-6"
    >
      <fieldset disabled={!canEdit}>
        <div className="grid gap-x-4 sm:grid-cols-2">
          {MONEY.map(([k, label, hint]) => (
            <Field
              key={k}
              label={label}
              id={`eq-${k}`}
              inputMode="decimal"
              autoComplete="off"
              defaultValue={String(input[k])}
              {...(hint ? { hint } : {})}
            />
          ))}
          <div className="mb-3 flex flex-col gap-1 text-xs text-fg-muted">
            <label htmlFor="eq-children">Ненавършили пълнолетие деца (чл. 22в)</label>
            <select
              id="eq-children"
              name="eq-children"
              className={inputClass}
              defaultValue={input.children}
            >
              <option value={0}>няма</option>
              <option value={1}>1</option>
              <option value={2}>2</option>
              <option value={3}>3 и повече</option>
            </select>
          </div>
          <Field
            label="Деца с 50 и над 50 % увреждане (чл. 22г)"
            id="eq-disabledChildren"
            inputMode="numeric"
            autoComplete="off"
            defaultValue={String(input.disabledChildren)}
          />
          <Field
            label="Документите са дадени на"
            id="eq-documentsOn"
            type="date"
            defaultValue={input.documentsOn}
            hint={`Облекченията се ползват при документи от 30.11 до 31.12.${year} г. (чл. 49, ал. 4).`}
          />
        </div>
        <div className="mb-3 flex flex-col gap-2 text-sm">
          <label className="flex items-center gap-2">
            <input type="checkbox" name="eq-disability" defaultChecked={input.disability} />
            Намалена работоспособност 50 и над 50 % (чл. 18, решение на ТЕЛК/НЕЛК)
          </label>
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              name="eq-publicDebtsDeclared"
              defaultChecked={input.publicDebtsDeclared}
            />
            Дадена е декларация по чл. 49, ал. 4, т. 9 (няма публични задължения за принудително
            изпълнение)
          </label>
        </div>
      </fieldset>
      <ErrorText>{error}</ErrorText>
      {saved ? (
        <p role="status" className="mb-2 text-sm text-positive">
          Записано. Преизчислете черновата.
        </p>
      ) : null}
      {canEdit ? (
        <Button inline type="submit" disabled={busy}>
          {busy ? 'Запис…' : 'Запиши данните'}
        </Button>
      ) : null}
    </form>
  );
}

export function CalculateEqualisationForm({
  year,
  needsReason,
  hasDraft,
}: {
  year: number;
  needsReason: boolean;
  hasDraft: boolean;
}) {
  const router = useRouter();
  const [error, setError] = useState('');
  const [problems, setProblems] = useState<Problem[]>([]);
  const [busy, setBusy] = useState(false);
  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const reason = String(new FormData(e.currentTarget).get('eq-reason') ?? '');
    setBusy(true);
    setError('');
    setProblems([]);
    const r = await calculateEqualisation({ year, reason });
    setBusy(false);
    if (r.error !== undefined) {
      setError(r.error);
      setProblems('problems' in r ? r.problems : []);
      return;
    }
    router.push(`/payroll/equalisation?year=${year}&eq=${'id' in r ? (r.id ?? '') : ''}`);
    router.refresh();
  }
  return (
    <form
      method="post"
      onSubmit={onSubmit}
      noValidate
      aria-label="Изчисляване на изравняването"
      className="mb-4"
    >
      <ErrorText>{error}</ErrorText>
      {problems.length > 0 ? (
        <ul className="mb-3 list-disc pl-5 text-sm text-negative" aria-label="Пречки">
          {problems.map((p) => (
            <li key={p.employee}>
              {p.employee}: {p.error}
            </li>
          ))}
        </ul>
      ) : null}
      {needsReason ? (
        <Field
          label="Основание за поправката"
          id="eq-reason"
          autoComplete="off"
          maxLength={300}
          hint="Изравняването е одобрено. Поправката става нова версия."
        />
      ) : null}
      <Button type="submit" inline disabled={busy} variant={needsReason ? 'secondary' : 'primary'}>
        {busy
          ? 'Изчисляване…'
          : hasDraft
            ? 'Преизчисли черновата'
            : needsReason
              ? 'Нова версия (поправка)'
              : 'Изчисли изравняването'}
      </Button>
    </form>
  );
}

export function ApproveEqualisationButton({ id, label }: { id: string; label: string }) {
  const router = useRouter();
  const [error, setError] = useState('');
  return (
    <span>
      <ConfirmDialog
        trigger={
          <Button inline aria-label={`Одобри ${label}`}>
            Одобри…
          </Button>
        }
        title={`Одобряване на ${label}`}
        description="Одобреното изравняване не се променя; поправката е нова версия с основание. Разликите се удържат или възстановяват до 31 януари."
        confirmLabel="Одобри"
        onConfirm={() =>
          void approveEqualisation(id).then((r) => {
            if (r.error !== undefined) setError(r.error);
            router.refresh();
          })
        }
      />
      <ErrorText>{error}</ErrorText>
    </span>
  );
}

export function DeleteEqualisationDraftButton({ id, year }: { id: string; year: number }) {
  const router = useRouter();
  const [error, setError] = useState('');
  return (
    <span>
      <ConfirmDialog
        trigger={
          <Button inline variant="secondary">
            Изтрий черновата…
          </Button>
        }
        title="Изтриване на черновата"
        description="Черновата на изравняването се изтрива. Данните от служителите остават."
        confirmLabel="Изтрий"
        onConfirm={() =>
          void deleteEqualisationDraft(id).then((r) => {
            if (r.error !== undefined) setError(r.error);
            router.push(`/payroll/equalisation?year=${year}`);
            router.refresh();
          })
        }
      />
      <ErrorText>{error}</ErrorText>
    </span>
  );
}
