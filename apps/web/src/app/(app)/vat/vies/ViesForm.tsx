'use client';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { Button, ErrorText, inputClass } from '@/components/ui';
import { downloadVies, saveViesData } from '../../vat-actions';

type Settings = {
  correspondenceAddress: string;
  name: string;
  city: string;
  postcode: string;
  address: string;
  capacity: 'A' | 'R' | '';
};

const FIELDS = [
  ['correspondenceAddress', 'Адрес за кореспонденция на фирмата', 200],
  ['name', 'Трите имена на подаващия', 150],
  ['city', 'Град (адрес на подаващия)', 50],
  ['postcode', 'Пощенски код', 4],
  ['address', 'Адрес на подаващия (кв., ж.к., ул., №)', 150],
] as const;

/**
 * The data of the sections VTR and VDR (saved with the VAT settings), the ЕГН/ЛНЧ typed
 * for this export only, and the download. The ЕГН is cleared after each download.
 */
export function ViesForm({
  settings,
  canEdit,
  problems,
  hasRows,
}: {
  settings: Settings;
  canEdit: boolean;
  problems: string[];
  hasRows: boolean;
}) {
  const router = useRouter();
  const [v, setV] = useState<Settings>(settings);
  const [personalId, setPersonalId] = useState('');
  const [error, setError] = useState('');
  const [list, setList] = useState<string[]>([]);
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);
  const shown = list.length ? list : problems;

  const save = () => {
    setBusy(true);
    setMsg('');
    void saveViesData(v).then((r) => {
      setBusy(false);
      if (r.error !== undefined) setError(r.error);
      else {
        setError('');
        setMsg('Данните са запазени.');
        router.refresh();
      }
    });
  };

  const download = () => {
    setBusy(true);
    setMsg('');
    void downloadVies({ personalId }).then((r) => {
      setBusy(false);
      setPersonalId('');
      if (r.error !== undefined) {
        setError(r.error);
        setList(r.problems ?? []);
        return;
      }
      setError('');
      setList([]);
      const bytes = Uint8Array.from(atob(r.base64), (ch) => ch.charCodeAt(0));
      const url = URL.createObjectURL(new Blob([bytes], { type: 'text/plain' }));
      const a = document.createElement('a');
      a.href = url;
      a.download = r.fileName;
      a.click();
      URL.revokeObjectURL(url);
      setMsg(`Файлът е изтеглен: ${r.fileName}.`);
    });
  };

  return (
    <div>
      <form
        method="post"
        className="mb-6"
        onSubmit={(e) => {
          e.preventDefault();
          save();
        }}
      >
        <fieldset className="mb-3 grid gap-3 sm:grid-cols-2">
          <legend className="mb-2 text-base font-semibold">Фирма и подаващ</legend>
          {FIELDS.map(([key, label, max]) => (
            <div key={key} className="flex flex-col gap-1 text-xs text-fg-muted">
              <label htmlFor={`vies-${key}`}>{label}</label>
              <input
                id={`vies-${key}`}
                className={inputClass}
                value={v[key]}
                maxLength={max}
                disabled={!canEdit}
                autoComplete="off"
                onChange={(e) => setV((x) => ({ ...x, [key]: e.target.value }))}
              />
            </div>
          ))}
          <div className="flex flex-col gap-1 text-xs text-fg-muted">
            <label htmlFor="vies-capacity">Качество на подаващия</label>
            <select
              id="vies-capacity"
              className={inputClass}
              value={v.capacity}
              disabled={!canEdit}
              onChange={(e) =>
                setV((x) => ({ ...x, capacity: e.target.value as Settings['capacity'] }))
              }
            >
              <option value="">— изберете —</option>
              <option value="R">Представляващ</option>
              <option value="A">Пълномощник</option>
            </select>
          </div>
        </fieldset>
        {canEdit ? (
          <Button inline type="submit" variant="secondary" disabled={busy}>
            Запази данните
          </Button>
        ) : (
          <p className="text-sm text-fg-muted">Данните се променят от главния счетоводител.</p>
        )}
      </form>

      {hasRows ? (
        <form
          method="post"
          onSubmit={(e) => {
            e.preventDefault();
            download();
          }}
        >
          <div className="mb-3 flex max-w-xs flex-col gap-1 text-xs text-fg-muted">
            <label htmlFor="vies-personal-id">ЕГН/ЛНЧ/служебен номер на подаващия</label>
            <input
              id="vies-personal-id"
              className={inputClass}
              value={personalId}
              inputMode="numeric"
              autoComplete="off"
              spellCheck={false}
              maxLength={15}
              aria-describedby="vies-personal-id-hint"
              onChange={(e) => setPersonalId(e.target.value)}
            />
            <span id="vies-personal-id-hint">
              Само за този файл: не се запазва и се изчиства след изтеглянето.
            </span>
          </div>
          <Button inline type="submit" disabled={busy || personalId.trim() === ''}>
            {busy ? 'Момент…' : 'Изтегли VIES.TXT'}
          </Button>
        </form>
      ) : null}

      <div className="mt-3">
        <ErrorText>{error}</ErrorText>
      </div>
      {msg ? (
        <p role="status" className="mb-3 text-sm text-positive">
          {msg}
        </p>
      ) : null}
      {shown.length > 0 ? (
        <section
          aria-labelledby="vies-problems"
          className="mb-4 rounded border border-negative p-3"
        >
          <h2 id="vies-problems" className="mb-1 text-sm font-semibold text-negative">
            Преди файла ({shown.length})
          </h2>
          <ul className="list-disc pl-5 text-sm">
            {shown.map((p) => (
              <li key={p}>{p}</li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}
