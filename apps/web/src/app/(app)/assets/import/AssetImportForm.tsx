'use client';
import { formatAmount } from '@kantora/domain';
import Link from '@/components/Link';
import { useRouter } from 'next/navigation';
import { useRef, useState } from 'react';
import { Button, ErrorText, Field, Kbd, inputClass } from '@/components/ui';
import { importAssets, type AssetImportResponse } from '../../asset-actions';

/**
 * 1) the date and the file, 2) "Провери": every problem by row, nothing written,
 * 3) "Внеси" for the same file and date. Ctrl+Enter checks or imports.
 */
export function AssetImportForm({ defaultDate }: { defaultDate: string }) {
  const router = useRouter();
  const input = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [date, setDate] = useState(defaultDate);
  const [busy, setBusy] = useState(false);
  const [res, setRes] = useState<AssetImportResponse | null>(null);

  const checked = res && !('error' in res) && res.ok && !res.committed ? res : null;
  const done = res && !('error' in res) && res.ok && res.committed ? res : null;

  async function send(commit: boolean) {
    if (!file) {
      setRes({ error: 'Изберете файл .xlsx.' });
      input.current?.focus();
      return;
    }
    setBusy(true);
    const f = new FormData();
    f.set('file', file);
    f.set('commit', commit ? '1' : '0');
    f.set('expectedSha256', commit && checked ? checked.sha256 : '');
    f.set('openingDate', date);
    const r = await importAssets(f);
    setBusy(false);
    setRes(r);
    if (!('error' in r) && r.ok && r.committed) router.refresh();
  }

  const s = res && !('error' in res) ? res.summary : null;
  const issues = res && !('error' in res) && !res.ok ? res.issues : [];
  return (
    <div
      onKeyDown={(e) => {
        if (e.ctrlKey && e.key === 'Enter') {
          e.preventDefault();
          void send(!!checked);
        }
      }}
    >
      <div className="mb-3 flex flex-wrap items-end gap-4">
        <Field
          id="asset-import-date"
          label="Натрупаните амортизации са към"
          type="date"
          value={date}
          onChange={(e) => {
            setDate(e.target.value);
            setRes(null);
          }}
          hint="Последният ден на месец."
        />
        <label className="mb-3 flex flex-col gap-1 text-xs text-fg-muted">
          Файл (.xlsx, до 10 MB)
          <input
            ref={input}
            type="file"
            accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
            className={`${inputClass} w-96`}
            onChange={(e) => {
              setFile(e.target.files?.[0] ?? null);
              setRes(null);
            }}
          />
        </label>
        <span className="mb-3 flex gap-2">
          <Button
            inline
            variant={checked ? 'secondary' : 'primary'}
            disabled={busy}
            onClick={() => void send(false)}
          >
            {busy && !checked ? 'Проверка…' : 'Провери'}
            {checked ? null : (
              <>
                {' '}
                <Kbd>Ctrl</Kbd>+<Kbd>Enter</Kbd>
              </>
            )}
          </Button>
          {checked ? (
            <Button inline disabled={busy} onClick={() => void send(true)}>
              {busy ? 'Внасяне…' : 'Внеси'} <Kbd>Ctrl</Kbd>+<Kbd>Enter</Kbd>
            </Button>
          ) : null}
        </span>
      </div>

      {res && 'error' in res ? <ErrorText>{res.error}</ErrorText> : null}

      {s ? (
        <section aria-label="Резултат от проверката" className="mb-4">
          <p
            role="status"
            className={`mb-2 text-sm ${done || checked ? 'text-positive' : 'text-negative'}`}
          >
            {done
              ? `Внесени са ${s.assets} актива.`
              : checked
                ? `Проверката мина: ${s.assets} актива. Нищо не е записано; натиснете „Внеси“.`
                : `Файлът не е внесен: ${issues.length === 1 ? '1 проблем' : `${issues.length} проблема`}. Поправете ги и проверете отново.`}
          </p>
          {s.totals.length && (done || checked) ? (
            <table className="mb-3 text-sm" aria-label="Суми във файла">
              <thead>
                <tr className="text-left text-xs text-fg-muted">
                  <th className="pr-4 font-normal">Валута на стойността</th>
                  <th className="pr-4 text-right font-normal">Отчетна стойност</th>
                  <th className="text-right font-normal">Натрупана амортизация</th>
                </tr>
              </thead>
              <tbody>
                {s.totals.map((t) => (
                  <tr key={t.currency}>
                    <td className="pr-4">{t.currency}</td>
                    <td className="pr-4 text-right tabular-nums">{formatAmount(t.cost)}</td>
                    <td className="text-right tabular-nums">{formatAmount(t.accumulated)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : null}
          {issues.length ? (
            <table className="w-full border-collapse text-sm" aria-label="Проблеми във файла">
              <thead>
                <tr className="border-b border-line-strong text-left text-xs text-fg-muted">
                  <th className="w-16 px-2 py-1 text-right font-normal">Ред</th>
                  <th className="px-2 py-1 font-normal">Проблем</th>
                </tr>
              </thead>
              <tbody>
                {issues.map((i, k) => (
                  <tr key={k} className="border-b border-line">
                    <td className="px-2 py-1 text-right tabular-nums">{i.row || ''}</td>
                    <td className="px-2 py-1 text-negative">{i.message}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : null}
          {done ? (
            <p className="text-sm">
              <Link className="text-accent underline" href="/assets">
                Към регистъра
              </Link>
            </p>
          ) : null}
        </section>
      ) : null}
    </div>
  );
}
