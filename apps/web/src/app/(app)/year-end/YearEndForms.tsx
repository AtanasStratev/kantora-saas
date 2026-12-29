'use client';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { Button, ErrorText, Field, Kbd, inputClass } from '@/components/ui';
import {
  carryBalancesForward,
  closeTheYear,
  markClosingAccount,
  markClosingByPrefix,
  openYearAfter,
  undoTheCarryForward,
  undoTheYearClose,
} from '../year-end-actions';

type Option = { id: string; label: string };

export function OpenNextYear({ year }: { year: number }) {
  const router = useRouter();
  const [error, setError] = useState('');
  return (
    <div>
      <ConfirmDialog
        trigger={<Button inline>Открий {year} г.…</Button>}
        title={`Откриване на ${year} г.`}
        description={`Създава ${year} г. с 12 месеца. Годината не може да се изтрие, ако в нея има статии.`}
        confirmLabel="Открий"
        onConfirm={() =>
          void openYearAfter().then((r) => {
            setError(r.error ?? '');
            router.refresh();
          })
        }
      />
      <ErrorText>{error}</ErrorText>
    </div>
  );
}

export function MarkByPrefix() {
  const router = useRouter();
  const [v, setV] = useState('');
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  async function run(closes: boolean) {
    setNote('');
    const r = await markClosingByPrefix(v, closes);
    if (r.error !== undefined) {
      setError(r.error);
      return;
    }
    setError('');
    setNote(`Променени сметки: ${r.changed}.`);
    router.refresh();
  }
  return (
    <form
      method="post"
      className="mb-3 flex flex-wrap items-end gap-2"
      aria-label="Отбелязване по номер"
      onSubmit={(e) => {
        e.preventDefault();
        void run(true);
      }}
    >
      <Field
        id="closing-prefixes"
        label="Сметки, започващи с"
        value={v}
        onChange={(e) => setV(e.target.value)}
        hint="Например 6, 7 за разходите и приходите по Националния сметкоплан."
      />
      <span className="mb-3 flex gap-2">
        <Button inline type="submit">
          Отбележи
        </Button>
        <Button inline variant="secondary" type="button" onClick={() => void run(false)}>
          Махни отметката
        </Button>
      </span>
      <span className="mb-3 w-full" aria-live="polite">
        <ErrorText>{error}</ErrorText>
        {note ? <span className="text-sm text-fg-muted">{note}</span> : null}
      </span>
    </form>
  );
}

export function ClosingAccountToggle({
  id,
  closes,
  label,
  disabled,
}: {
  id: string;
  closes: boolean;
  label: string;
  disabled: boolean;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  return (
    <span>
      <input
        type="checkbox"
        className="size-4 accent-accent"
        aria-label={`${label}: приключва се`}
        checked={closes}
        disabled={disabled || busy}
        onChange={async (e) => {
          setBusy(true);
          const r = await markClosingAccount(id, e.target.checked);
          setBusy(false);
          setError(r.error ?? '');
          router.refresh();
        }}
      />
      <ErrorText>{error}</ErrorText>
    </span>
  );
}

export function CloseYearForm({
  accounts,
  defaultAccountId,
  date,
}: {
  accounts: Option[];
  defaultAccountId: string | null;
  date: string;
}) {
  const router = useRouter();
  const [accountId, setAccountId] = useState(defaultAccountId ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function submit() {
    setBusy(true);
    const r = await closeTheYear(accountId);
    setBusy(false);
    if (r.error !== undefined) {
      setError(r.error);
      return;
    }
    setError('');
    router.refresh();
  }
  return (
    <form
      method="post"
      className="rounded border border-line bg-surface-raised p-4"
      aria-label="Приключване на годината"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
      onKeyDown={(e) => {
        if (e.ctrlKey && e.key === 'Enter') {
          e.preventDefault();
          void submit();
        }
      }}
    >
      <div className="mb-3 flex max-w-md flex-col gap-1">
        <label htmlFor="result-account" className="text-xs text-fg-muted">
          Сметка за финансовия резултат
        </label>
        <select
          id="result-account"
          className={inputClass}
          value={accountId}
          onChange={(e) => setAccountId(e.target.value)}
        >
          <option value="">— изберете —</option>
          {accounts.map((a) => (
            <option key={a.id} value={a.id}>
              {a.label}
            </option>
          ))}
        </select>
      </div>
      <p className="mb-3 text-sm text-fg-muted">
        Една статия към {date}. Отменя се със сторно. Данъкът върху печалбата не се начислява тук.
      </p>
      <ErrorText>{error}</ErrorText>
      <Button inline type="submit" disabled={busy}>
        {busy ? 'Приключване…' : 'Приключи годината'} <Kbd>Ctrl</Kbd>+<Kbd>Enter</Kbd>
      </Button>
    </form>
  );
}

export function UndoYearClose({ locked }: { locked: boolean }) {
  const router = useRouter();
  const [error, setError] = useState('');
  return (
    <div className="mt-3">
      <ConfirmDialog
        trigger={
          <Button inline variant="secondary" disabled={locked}>
            Отмени приключването…
          </Button>
        }
        title="Отмяна на приключването"
        description="Статията за приключването се сторнира към същата дата. Сметките за приходи и разходи отново ще имат салда."
        confirmLabel="Отмени приключването"
        onConfirm={() =>
          void undoTheYearClose().then((r) => {
            setError(r.error ?? '');
            router.refresh();
          })
        }
      />
      <ErrorText>{error}</ErrorText>
    </div>
  );
}

/** Posts (or, after a correction of the old year, redoes) the carry-forward of the balances. */
export function CarryForwardButton({
  year,
  date,
  redo,
  disabled,
}: {
  year: number;
  date: string;
  redo: boolean;
  disabled: boolean;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const run = async () => {
    setBusy(true);
    const r = await carryBalancesForward(redo);
    setBusy(false);
    setError('error' in r && r.error ? r.error : '');
    router.refresh();
  };
  return (
    <div className="mt-3">
      {redo ? (
        <ConfirmDialog
          trigger={
            <Button inline disabled={disabled || busy}>
              Направи преноса наново…
            </Button>
          }
          title="Нов пренос на салдата"
          description={`Старата статия с началните салда се сторнира към ${date} и се записва нова по сегашните салда. Проверете отчетите за ${year} г. след това.`}
          confirmLabel="Направи преноса наново"
          onConfirm={() => void run()}
        />
      ) : (
        <Button inline disabled={disabled || busy} onClick={() => void run()}>
          Пренеси салдата в {year} г.
        </Button>
      )}
      <ErrorText>{error}</ErrorText>
    </div>
  );
}

export function UndoCarryForward({ date, locked }: { date: string; locked: boolean }) {
  const router = useRouter();
  const [error, setError] = useState('');
  return (
    <div className="mt-3">
      <ConfirmDialog
        trigger={
          <Button inline variant="secondary" disabled={locked}>
            Отмени преноса…
          </Button>
        }
        title="Отмяна на преноса на салдата"
        description={`Статията с началните салда се сторнира към ${date}. Новата година остава без начални салда.`}
        confirmLabel="Отмени преноса"
        onConfirm={() =>
          void undoTheCarryForward().then((r) => {
            setError(r.error ?? '');
            router.refresh();
          })
        }
      />
      <ErrorText>{error}</ErrorText>
    </div>
  );
}
