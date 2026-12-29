'use client';
import { formatAmount, RETURN_CELLS } from '@kantora/domain';
import { useState } from 'react';
import { Button, ErrorText, inputClass } from '@/components/ui';
import { downloadVatReturn, previewVatReturn, type ReturnInput } from '../../vat-actions';

type View = { cells: Record<string, string>; problems: string[]; notices: string[] };

const CHOICES = [
  ['coefficient', '01-33', 'Коефициент по чл. 73, ал. 5 ЗДДС (0.00–1.00)'],
  ['deducted', '01-70', 'Данък за внасяне, приспаднат по чл. 92, ал. 1 ЗДДС'],
  ['refund80', '01-80', 'Възстановяване по чл. 92, ал. 1 ЗДДС'],
  ['refund81', '01-81', 'Възстановяване по чл. 92, ал. 3 ЗДДС'],
  ['refund82', '01-82', 'Възстановяване по чл. 92, ал. 4 ЗДДС'],
] as const;
const CHOICE_CELLS = new Set<string>(CHOICES.map((c) => c[1]));

/** The return's cells and the choices; Изчисли recomputes, Изтегли gives the zip for НАП. */
export function VatReturnForm({ initial, submitter }: { initial: View; submitter: string }) {
  const [input, setInput] = useState<ReturnInput>({
    coefficient: '0.00',
    deducted: '0.00',
    refund80: '0.00',
    refund81: '0.00',
    refund82: '0.00',
    submitter,
  });
  const [view, setView] = useState<View>(initial);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState('');

  const recompute = () => {
    setBusy(true);
    setDone('');
    void previewVatReturn(input).then((r) => {
      setBusy(false);
      if (r.error !== undefined) setError(r.error);
      else {
        setError('');
        setView(r);
      }
    });
  };

  const download = () => {
    setBusy(true);
    setDone('');
    void downloadVatReturn(input).then((r) => {
      setBusy(false);
      if (r.error !== undefined) {
        setError(r.error);
        if (r.problems) setView((v) => ({ ...v, problems: r.problems ?? [] }));
        return;
      }
      setError('');
      const bytes = Uint8Array.from(atob(r.base64), (ch) => ch.charCodeAt(0));
      const url = URL.createObjectURL(new Blob([bytes], { type: 'application/zip' }));
      const a = document.createElement('a');
      a.href = url;
      a.download = r.fileName;
      a.click();
      URL.revokeObjectURL(url);
      setDone(`Файловете са изтеглени: ${r.fileName} (DEKLAR.TXT, PRODAGBI.TXT, POKUPKI.TXT).`);
    });
  };

  return (
    <form
      method="post"
      onSubmit={(e) => {
        e.preventDefault();
        recompute();
      }}
    >
      <fieldset className="mb-4 grid gap-3 sm:grid-cols-2">
        <legend className="mb-2 text-base font-semibold">Попълва се от вас</legend>
        {CHOICES.map(([key, code, label]) => (
          <div key={key} className="flex flex-col gap-1 text-xs text-fg-muted">
            <label htmlFor={`ret-${key}`}>
              <span className="tabular-nums">{code}</span> {label}
            </label>
            <input
              id={`ret-${key}`}
              className={`${inputClass} text-right tabular-nums`}
              inputMode="decimal"
              autoComplete="off"
              value={input[key]}
              onChange={(e) => setInput((x) => ({ ...x, [key]: e.target.value.replace(',', '.') }))}
            />
          </div>
        ))}
        <div className="flex flex-col gap-1 text-xs text-fg-muted">
          <label htmlFor="ret-submitter">
            <span className="tabular-nums">00-04</span> Лице, подаващо данните (име)
          </label>
          <input
            id="ret-submitter"
            className={inputClass}
            autoComplete="off"
            maxLength={50}
            value={input.submitter}
            onChange={(e) => setInput((x) => ({ ...x, submitter: e.target.value }))}
          />
        </div>
      </fieldset>
      <div className="mb-4 flex flex-wrap gap-2">
        <Button inline type="submit" variant="secondary" disabled={busy}>
          Изчисли
        </Button>
        <Button inline type="button" disabled={busy || view.problems.length > 0} onClick={download}>
          {busy ? 'Момент…' : 'Изтегли файловете за НАП'}
        </Button>
      </div>
      <ErrorText>{error}</ErrorText>
      {done ? (
        <p role="status" className="mb-3 text-sm text-positive">
          {done}
        </p>
      ) : null}
      {view.problems.length > 0 ? (
        <section aria-labelledby="ret-problems" className="mb-4 rounded border border-negative p-3">
          <h2 id="ret-problems" className="mb-1 text-sm font-semibold text-negative">
            Преди файловете ({view.problems.length})
          </h2>
          <ul className="list-disc pl-5 text-sm">
            {view.problems.map((p) => (
              <li key={p}>{p}</li>
            ))}
          </ul>
        </section>
      ) : null}
      {view.notices.length > 0 ? (
        <section aria-labelledby="ret-notices" className="mb-4 rounded border border-line p-3">
          <h2 id="ret-notices" className="mb-1 text-sm font-semibold">
            За сведение
          </h2>
          <ul className="list-disc pl-5 text-sm">
            {view.notices.map((p) => (
              <li key={p}>{p}</li>
            ))}
          </ul>
        </section>
      ) : null}
      <table className="w-full border-collapse text-sm" aria-label="Клетки на справка-декларацията">
        <thead>
          <tr className="border-b border-line-strong text-left text-xs text-fg-muted">
            <th className="px-2 py-1 font-normal">Клетка</th>
            <th className="px-2 py-1 font-normal">Показател</th>
            <th className="px-2 py-1 text-right font-normal">Сума</th>
          </tr>
        </thead>
        <tbody>
          {RETURN_CELLS.map((c) => (
            <tr key={c.code} className="border-b border-line">
              <td className="px-2 py-1 tabular-nums">{c.code}</td>
              <td className="px-2 py-1">
                {c.label}
                {CHOICE_CELLS.has(c.code) ? (
                  <span className="text-xs text-fg-muted"> (попълва се от вас)</span>
                ) : null}
              </td>
              <td className="px-2 py-1 text-right tabular-nums" data-testid={`cell-${c.code}`}>
                {c.code === '01-33'
                  ? (view.cells[c.code] ?? '').replace('.', ',')
                  : formatAmount(view.cells[c.code] ?? '0')}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </form>
  );
}
