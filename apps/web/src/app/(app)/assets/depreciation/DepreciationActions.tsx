'use client';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { Button, ErrorText, Kbd } from '@/components/ui';
import { accrueDepreciation, undoDepreciation } from '../../asset-actions';

/** Posts the month's accrual. Ctrl+Enter posts from anywhere on the form. */
export function AccrueButton({ periodId, label }: { periodId: string; label: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function submit() {
    setError('');
    setBusy(true);
    const r = await accrueDepreciation(periodId);
    setBusy(false);
    if (r.error !== undefined) {
      setError(r.error);
      return;
    }
    router.replace(`/assets/depreciation?posted=${r.entryId}`);
    router.refresh();
  }

  return (
    <form
      method="post"
      className="rounded border border-line bg-surface-raised p-4"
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
      <ErrorText>{error}</ErrorText>
      <Button inline type="submit" disabled={busy}>
        {busy ? 'Начисляване…' : `Начисли амортизациите за ${label}`} <Kbd>Ctrl</Kbd>+
        <Kbd>Enter</Kbd>
      </Button>
      <p className="mt-2 text-xs text-fg-muted">
        Една статия към последния ден на месеца. Отмяна: сторно от този екран.
      </p>
    </form>
  );
}

/** Undoes the month's accrual (reverses its entry). */
export function UndoButton({ runId, label }: { runId: string; label: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function undo() {
    setError('');
    setBusy(true);
    const r = await undoDepreciation(runId);
    setBusy(false);
    if (r.error !== undefined) {
      setError(r.error);
      return;
    }
    router.replace('/assets/depreciation?undone=1');
    router.refresh();
  }

  return (
    <div className="mt-3">
      <ErrorText>{error}</ErrorText>
      <Button inline variant="secondary" type="button" disabled={busy} onClick={() => void undo()}>
        {busy ? 'Отмяна…' : `Отмени начисляването за ${label}`}
      </Button>
    </div>
  );
}
