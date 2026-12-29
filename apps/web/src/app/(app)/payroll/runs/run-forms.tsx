'use client';
import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { Button, ErrorText, Field } from '@/components/ui';
import { approveRun, calculateRun, deleteRunDraft } from '../../payroll-actions';

type Problem = { employee: string; error: string };

/** Calculate (or recalculate) the month's register; a correction after approval needs a reason. */
export function CalculateRunForm({
  year,
  month,
  needsReason,
  hasDraft,
}: {
  year: number;
  month: number;
  needsReason: boolean;
  hasDraft: boolean;
}) {
  const router = useRouter();
  const [error, setError] = useState('');
  const [problems, setProblems] = useState<Problem[]>([]);
  const [busy, setBusy] = useState(false);
  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const reason = String(new FormData(e.currentTarget).get('run-reason') ?? '');
    setBusy(true);
    setError('');
    setProblems([]);
    const r = await calculateRun({ year, month, reason });
    setBusy(false);
    if (r.error !== undefined) {
      setError(r.error);
      setProblems('problems' in r ? r.problems : []);
      return;
    }
    router.push(`/payroll/runs?month=${year}-${String(month).padStart(2, '0')}&run=${r.id ?? ''}`);
    router.refresh();
  }
  return (
    <form
      method="post"
      onSubmit={onSubmit}
      noValidate
      aria-label="Изчисляване на ведомостта"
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
          id="run-reason"
          autoComplete="off"
          maxLength={300}
          hint="Ведомостта за месеца е одобрена. Поправката става нова версия."
        />
      ) : null}
      <Button type="submit" inline disabled={busy} variant={needsReason ? 'secondary' : 'primary'}>
        {busy
          ? 'Изчисляване…'
          : hasDraft
            ? 'Преизчисли черновата'
            : needsReason
              ? 'Нова версия (поправка)'
              : 'Изчисли ведомостта'}
      </Button>
    </form>
  );
}

export function ApproveRunButton({ id, label }: { id: string; label: string }) {
  const router = useRouter();
  const [error, setError] = useState('');
  return (
    <span>
      <ConfirmDialog
        trigger={<Button inline>Одобри…</Button>}
        title={`Одобряване на ${label}`}
        description="Одобрената ведомост не се променя. Поправка се прави с нова версия, която заменя тази при одобряването си."
        confirmLabel="Одобри"
        onConfirm={() =>
          void approveRun(id).then((r) => {
            if (r.error !== undefined) setError(r.error);
            router.refresh();
          })
        }
      />
      <ErrorText>{error}</ErrorText>
    </span>
  );
}

export function DeleteDraftButton({ id, month }: { id: string; month: string }) {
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
        description="Черновата и фишовете ѝ изчезват. Записът остава в одита."
        confirmLabel="Изтрий"
        onConfirm={() =>
          void deleteRunDraft(id).then((r) => {
            if (r.error !== undefined) setError(r.error);
            router.push(`/payroll/runs?month=${month}`);
            router.refresh();
          })
        }
      />
      <ErrorText>{error}</ErrorText>
    </span>
  );
}
