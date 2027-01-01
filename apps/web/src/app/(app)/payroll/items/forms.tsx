'use client';
import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { Button, ErrorText, Field, inputClass } from '@/components/ui';
import { addItem, removeItem, stopItem } from '../../payroll-actions';

type Kind = {
  kind: string;
  label: string;
  group: 'addition' | 'deduction';
  recurring: boolean;
  about: string;
};

/** One addition or deduction; the employee stays chosen for the next one. */
export function NewItemForm({
  month,
  monthName,
  contract,
  contracts,
  kinds,
}: {
  month: string;
  monthName: string;
  contract: string;
  contracts: { id: string; label: string }[];
  kinds: Kind[];
}) {
  const router = useRouter();
  const [kind, setKind] = useState('');
  const [repeat, setRepeat] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState('');
  const [busy, setBusy] = useState(false);
  const chosen = kinds.find((k) => k.kind === kind);
  const recurring = repeat && chosen?.recurring === true;
  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const d = new FormData(form);
    const s = (k: string) => String(d.get(k) ?? '');
    setBusy(true);
    setError('');
    setSaved('');
    if (!s('item-contract') || !kind) {
      setBusy(false);
      setError(!s('item-contract') ? 'Изберете служител.' : 'Изберете вид.');
      return;
    }
    const r = await addItem({
      contractId: s('item-contract'),
      kind,
      amount: s('item-amount'),
      note: s('item-note'),
      month,
      recurring,
      toMonth: recurring ? s('item-to') : '',
    });
    setBusy(false);
    if (r.error !== undefined) {
      setError(r.error);
      return;
    }
    for (const name of ['item-amount', 'item-note']) {
      const el = form.elements.namedItem(name);
      if (el instanceof HTMLInputElement) el.value = '';
    }
    setSaved(`Записано: ${chosen?.label ?? ''}.`);
    form.querySelector<HTMLSelectElement>('#item-contract')?.focus();
    router.refresh();
  }
  return (
    <form
      method="post"
      onSubmit={onSubmit}
      noValidate
      aria-label="Нова добавка или удръжка"
      className="flex flex-col"
    >
      <ErrorText>{error}</ErrorText>
      {saved ? (
        <p role="status" className="mb-2 text-sm text-positive">
          {saved}
        </p>
      ) : null}
      <div className="mb-3 flex flex-col gap-1">
        <label htmlFor="item-contract" className="text-sm">
          Служител
        </label>
        <select
          id="item-contract"
          name="item-contract"
          defaultValue={contract}
          className={inputClass}
        >
          <option value="">— изберете —</option>
          {contracts.map((k) => (
            <option key={k.id} value={k.id}>
              {k.label}
            </option>
          ))}
        </select>
      </div>
      <div className="mb-3 flex flex-col gap-1">
        <label htmlFor="item-kind" className="text-sm">
          Вид
        </label>
        <select
          id="item-kind"
          value={kind}
          onChange={(e) => setKind(e.target.value)}
          className={inputClass}
          aria-describedby={chosen ? 'item-about' : undefined}
        >
          <option value="">— изберете —</option>
          {(['addition', 'deduction'] as const).map((g) => (
            <optgroup key={g} label={g === 'addition' ? 'Добавки' : 'Удръжки'}>
              {kinds
                .filter((k) => k.group === g)
                .map((k) => (
                  <option key={k.kind} value={k.kind}>
                    {k.label}
                  </option>
                ))}
            </optgroup>
          ))}
        </select>
        {chosen ? (
          <p id="item-about" className="text-xs text-fg-muted">
            {chosen.about}
          </p>
        ) : null}
      </div>
      <Field label="Сума (€)" id="item-amount" inputMode="decimal" autoComplete="off" />
      <Field
        label="Бележка (по желание)"
        id="item-note"
        autoComplete="off"
        maxLength={120}
        hint="Вижда се във фиша, например номер на делото."
      />
      {chosen?.recurring ? (
        <div className="mb-3 flex items-start gap-2">
          <input
            id="item-repeat"
            type="checkbox"
            className="mt-1"
            checked={repeat}
            onChange={(e) => setRepeat(e.target.checked)}
          />
          <label htmlFor="item-repeat" className="text-sm">
            Всеки месец от {monthName} нататък
          </label>
        </div>
      ) : null}
      {recurring ? (
        <Field
          label="Последен месец (по желание)"
          id="item-to"
          type="month"
          min={month}
          hint="Без него важи, докато го спрете."
        />
      ) : null}
      <Button type="submit" disabled={busy}>
        {busy ? 'Запис…' : 'Добави'}
      </Button>
    </form>
  );
}

function Act({
  trigger,
  title,
  description,
  confirmLabel,
  run,
}: {
  trigger: { text: string; label: string };
  title: string;
  description: string;
  confirmLabel: string;
  run: () => Promise<{ error?: string | undefined }>;
}) {
  const router = useRouter();
  const [error, setError] = useState('');
  return (
    <span>
      <ConfirmDialog
        trigger={
          <Button inline variant="secondary" aria-label={trigger.label}>
            {trigger.text}
          </Button>
        }
        title={title}
        description={description}
        confirmLabel={confirmLabel}
        onConfirm={() =>
          void run().then((r) => {
            setError(r.error ?? '');
            router.refresh();
          })
        }
      />
      <ErrorText>{error}</ErrorText>
    </span>
  );
}

export function StopItemButton({
  id,
  label,
  month,
  monthName,
}: {
  id: string;
  label: string;
  month: string;
  monthName: string;
}) {
  return (
    <Act
      trigger={{ text: 'Спри…', label: `Спри: ${label}` }}
      title={`Спиране: ${label}`}
      description={`За последно влиза във ведомостта за ${monthName}. Предишните месеци не се променят.`}
      confirmLabel="Спри"
      run={() => stopItem(id, month)}
    />
  );
}

export function DeleteItemButton({ id, label }: { id: string; label: string }) {
  return (
    <Act
      trigger={{ text: 'Изтрий…', label: `Изтрий: ${label}` }}
      title={`Изтриване: ${label}`}
      description="Изчезва за всички месеци, за които е въведено. Одобрените ведомости не се променят. Записът остава в одита."
      confirmLabel="Изтрий"
      run={() => removeItem(id)}
    />
  );
}
