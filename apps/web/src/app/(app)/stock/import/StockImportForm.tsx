'use client';
import { formatAmount } from '@kantora/domain';
import Link from '@/components/Link';
import { useRouter } from 'next/navigation';
import { useRef, useState } from 'react';
import { Button, ErrorText, Field, Kbd, inputClass } from '@/components/ui';
import { importStock, type StockImportResponse } from '../../stock-actions';

/**
 * 1) the date and the file, 2) "Провери": every problem by sheet and row, nothing
 * written, 3) "Внеси" for the same file and date. Ctrl+Enter checks or imports.
 */
export function StockImportForm({ defaultDate }: { defaultDate: string }) {
  const router = useRouter();
  const input = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [date, setDate] = useState(defaultDate);
  const [busy, setBusy] = useState(false);
  const [res, setRes] = useState<StockImportResponse | null>(null);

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
    f.set('date', date);
    const r = await importStock(f);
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
          id="stock-import-date"
          label="Дата на началните наличности"
          type="date"
          value={date}
          onChange={(e) => {
            setDate(e.target.value);
            setRes(null);
          }}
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
              ? 'Вносът е записан.'
              : checked
                ? 'Проверката мина. Нищо не е записано; натиснете „Внеси“.'
                : `Файлът не е внесен: ${issues.length === 1 ? '1 проблем' : `${issues.length} проблема`}. Поправете ги и проверете отново.`}
          </p>
          {done || checked ? (
            <ul className="mb-3 text-sm">
              <li>
                Складове: нови {s.warehouses.added}, вече съществуващи {s.warehouses.existing}
              </li>
              <li>
                Артикули: нови {s.items.added}, вече съществуващи {s.items.existing}
              </li>
              <li>
                Начални наличности: {s.opening.lines} реда в {s.opening.movements} движения, на
                стойност {formatAmount(s.opening.value)}
              </li>
            </ul>
          ) : null}
          {issues.length ? (
            <table className="w-full border-collapse text-sm" aria-label="Проблеми във файла">
              <thead>
                <tr className="border-b border-line-strong text-left text-xs text-fg-muted">
                  <th className="w-44 px-2 py-1 font-normal">Лист</th>
                  <th className="w-16 px-2 py-1 text-right font-normal">Ред</th>
                  <th className="px-2 py-1 font-normal">Проблем</th>
                </tr>
              </thead>
              <tbody>
                {issues.map((i, k) => (
                  <tr key={k} className="border-b border-line">
                    <td className="px-2 py-1">{i.sheet}</td>
                    <td className="px-2 py-1 text-right tabular-nums">{i.row || ''}</td>
                    <td className="px-2 py-1 text-negative">{i.message}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : null}
          {done ? (
            <p className="text-sm">
              <Link className="text-accent underline" href="/stock/balances">
                Към наличностите
              </Link>
            </p>
          ) : null}
        </section>
      ) : null}
    </div>
  );
}
