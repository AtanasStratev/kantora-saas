'use client';
import { POSTING_ROLE_LABEL, POSTING_ROLES, type PostingRole } from '@kantora/domain';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { Button, ErrorText, inputClass } from '@/components/ui';
import { postEqualisation, postRun, savePostingSettings } from '../../payroll-actions';

/** Which accounts the payroll register posts to (ADR-0050). */
export function PostingSettingsForm({
  settings,
  accounts,
  canEdit,
}: {
  settings: Record<PostingRole, string | null>;
  accounts: { id: string; label: string }[];
  canEdit: boolean;
}) {
  const router = useRouter();
  const [v, setV] = useState(
    Object.fromEntries(POSTING_ROLES.map((r) => [r, settings[r] ?? ''])) as Record<
      PostingRole,
      string
    >,
  );
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);
  return (
    <form
      method="post"
      aria-label="Сметки за заплатите"
      onSubmit={(e) => {
        e.preventDefault();
        setBusy(true);
        setSaved(false);
        void savePostingSettings(v).then((r) => {
          setBusy(false);
          if (r.error !== undefined) setError(r.error);
          else {
            setError('');
            setSaved(true);
            router.refresh();
          }
        });
      }}
    >
      <div className="mb-4 grid gap-3 sm:grid-cols-2">
        {POSTING_ROLES.map((key) => (
          <div key={key} className="flex flex-col gap-1 text-xs text-fg-muted">
            <label htmlFor={`pps-${key}`}>{POSTING_ROLE_LABEL[key]}</label>
            <select
              id={`pps-${key}`}
              className={inputClass}
              value={v[key]}
              disabled={!canEdit}
              onChange={(e) => setV((x) => ({ ...x, [key]: e.target.value }))}
            >
              <option value="">— не е избрана —</option>
              {accounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.label}
                </option>
              ))}
            </select>
          </div>
        ))}
      </div>
      <ErrorText>{error}</ErrorText>
      {saved ? (
        <p role="status" className="mb-2 text-sm text-positive">
          Настройките са запазени.
        </p>
      ) : null}
      {canEdit ? (
        <Button inline type="submit" disabled={busy}>
          {busy ? 'Запис…' : 'Запази сметките'}
        </Button>
      ) : null}
    </form>
  );
}

export function PostRunButton({
  id,
  label,
  reverses,
}: {
  id: string;
  label: string;
  reverses: number[];
}) {
  const router = useRouter();
  const [error, setError] = useState('');
  return (
    <span>
      <ConfirmDialog
        trigger={
          <Button inline aria-label={`Осчетоводи ${label}`}>
            Осчетоводи…
          </Button>
        }
        title={`Осчетоводяване на ${label}`}
        description={
          reverses.length > 0
            ? `Първо се сторнира статията на заменената версия (${reverses.map((v) => `версия ${v}`).join(', ')}), после се пуска нова статия с последния ден на месеца.`
            : 'Пуска се една статия с последния ден на месеца по избраните сметки.'
        }
        confirmLabel="Осчетоводи"
        onConfirm={() =>
          void postRun(id).then((r) => {
            if (r.error !== undefined) setError(r.error);
            router.refresh();
          })
        }
      />
      <ErrorText>{error}</ErrorText>
    </span>
  );
}

export function PostEqualisationButton({
  id,
  label,
  date,
}: {
  id: string;
  label: string;
  date: string;
}) {
  const router = useRouter();
  const [error, setError] = useState('');
  return (
    <span>
      <ConfirmDialog
        trigger={
          <Button inline aria-label={`Осчетоводи ${label}`}>
            Осчетоводи…
          </Button>
        }
        title={`Осчетоводяване на ${label}`}
        description={`Статия с дата ${date} между задълженията към персонала и за данъка; статията на заменена версия се сторнира.`}
        confirmLabel="Осчетоводи"
        onConfirm={() =>
          void postEqualisation(id).then((r) => {
            if (r.error !== undefined) setError(r.error);
            router.refresh();
          })
        }
      />
      <ErrorText>{error}</ErrorText>
    </span>
  );
}
