'use client';
import { formatAmount, formatDate, type StatementMapping } from '@kantora/domain';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { Button, ErrorText, inputClass } from '@/components/ui';
import { statementFile, type StatementResponse } from '../../bank-import-actions';

type Ok = Exclude<StatementResponse, { error: string }>;
const FIELDS: [keyof StatementMapping, string, boolean][] = [
  ['date', 'Дата', true],
  ['amount', 'Сума (със знак, + е постъпление)', false],
  ['debit', 'Дебит (плащания)', false],
  ['credit', 'Кредит (постъпления)', false],
  ['counterparty', 'Контрагент', false],
  ['counterpartyIban', 'IBAN на контрагента', false],
  ['description', 'Основание', false],
  ['reference', 'Референция на банката', false],
];
const EMPTY: StatementMapping = {
  headerRows: 1,
  date: 0,
  amount: null,
  debit: null,
  credit: null,
  counterparty: null,
  counterpartyIban: null,
  description: null,
  reference: null,
};
const letter = (i: number) =>
  i < 26
    ? String.fromCharCode(65 + i)
    : `${String.fromCharCode(64 + Math.floor(i / 26))}${String.fromCharCode(65 + (i % 26))}`;

export function StatementImport({
  accounts,
  accountId,
}: {
  accounts: { id: string; label: string }[];
  accountId: string;
}) {
  const router = useRouter();
  const [account, setAccount] = useState(accountId);
  const [file, setFile] = useState<File | null>(null);
  const [data, setData] = useState<Ok | null>(null);
  const [mapping, setMapping] = useState<StatementMapping>(EMPTY);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const send = (mode: 'read' | 'preview' | 'commit') => {
    if (!file) return setError('Изберете файл.');
    const f = new FormData();
    f.set('file', file);
    f.set('mode', mode);
    f.set('bankAccountId', account);
    f.set('mapping', JSON.stringify(mapping));
    f.set('expectedSha256', data?.sha256 ?? '');
    setBusy(true);
    void statementFile(f).then((r) => {
      setBusy(false);
      if ('error' in r) return setError(r.error);
      setError('');
      setData(r);
      if (mode === 'read') setMapping(r.mapping ?? EMPTY);
      if (r.preview?.committed) router.refresh();
    });
  };

  const width = Math.max(0, ...(data?.sample.map((r) => r.length) ?? [0]));
  const header = data?.sample[Math.max(0, mapping.headerRows - 1)] ?? [];
  const p = data?.preview;

  return (
    <div>
      <form
        method="post"
        className="mb-4 flex flex-wrap items-end gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          send('read');
        }}
      >
        <div className="flex flex-col gap-1 text-xs text-fg-muted">
          <label htmlFor="si-account">Банкова сметка</label>
          <select
            id="si-account"
            className={inputClass}
            value={account}
            onChange={(e) => setAccount(e.target.value)}
          >
            {accounts.map((a) => (
              <option key={a.id} value={a.id}>
                {a.label}
              </option>
            ))}
          </select>
        </div>
        <div className="flex flex-col gap-1 text-xs text-fg-muted">
          <label htmlFor="si-file">Файл (.csv, .xlsx или CAMT.053 .xml)</label>
          <input
            id="si-file"
            type="file"
            accept=".csv,.txt,.xlsx,.xml"
            className="text-sm text-fg"
            onChange={(e) => {
              setFile(e.target.files?.[0] ?? null);
              setData(null);
            }}
          />
        </div>
        <Button inline type="submit" variant="secondary" disabled={busy || !file}>
          Прочети файла
        </Button>
      </form>
      <ErrorText>{error}</ErrorText>

      {data?.camt ? (
        <section aria-labelledby="si-camt" className="mb-4">
          <h2 id="si-camt" className="mb-1 text-sm font-semibold">
            „{data.fileName}“: извлечение CAMT.053
          </h2>
          <dl className="mb-3 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
            <dt className="text-fg-muted">Начално салдо</dt>
            <dd className="tabular-nums">
              {data.camt.opening
                ? `${formatAmount(data.camt.opening.amount)} към ${formatDate(data.camt.opening.date)}`
                : 'няма във файла'}
            </dd>
            <dt className="text-fg-muted">Крайно салдо</dt>
            <dd className="tabular-nums">
              {data.camt.closing
                ? `${formatAmount(data.camt.closing.amount)} към ${formatDate(data.camt.closing.date)}`
                : 'няма във файла'}
            </dd>
          </dl>
          {data.camt.skipped.length ? (
            <div className="mb-3 text-sm">
              <p className="mb-1">Пропуснати записи (не се внасят):</p>
              <ul className="list-disc pl-5 text-fg-muted">
                {data.camt.skipped.map((x) => (
                  <li key={x.row}>
                    Запис {x.row}: {x.reason}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          <Button
            inline
            type="button"
            disabled={busy || !p || p.committed || p.problems.length > 0 || p.imported.length === 0}
            onClick={() => send('commit')}
          >
            {busy ? 'Момент…' : 'Внеси'}
          </Button>
        </section>
      ) : null}

      {data && !data.camt ? (
        <>
          <section aria-labelledby="si-sample" className="mb-4">
            <h2 id="si-sample" className="mb-1 text-sm font-semibold">
              Първите редове на „{data.fileName}“ ({data.totalRows} реда)
            </h2>
            <div className="overflow-x-auto">
              <table
                className="w-full border-collapse text-xs"
                aria-label="Първите редове на файла"
              >
                <thead>
                  <tr className="border-b border-line-strong text-left text-fg-muted">
                    <th className="px-2 py-1 font-normal">Ред</th>
                    {Array.from({ length: width }, (_, i) => (
                      <th key={i} className="px-2 py-1 font-normal">
                        {letter(i)}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {data.sample.map((r, i) => (
                    <tr
                      key={i}
                      className={`border-b border-line ${i < mapping.headerRows ? 'text-fg-muted' : ''}`}
                    >
                      <td className="px-2 py-1 tabular-nums">{i + 1}</td>
                      {Array.from({ length: width }, (_, j) => (
                        <td key={j} className="max-w-48 truncate px-2 py-1">
                          {r[j] ?? ''}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          <form
            method="post"
            onSubmit={(e) => {
              e.preventDefault();
              send('preview');
            }}
          >
            <fieldset className="mb-4 grid gap-3 sm:grid-cols-3">
              <legend className="mb-2 text-base font-semibold">Кои са колоните</legend>
              <div className="flex flex-col gap-1 text-xs text-fg-muted">
                <label htmlFor="si-header">Редове със заглавия (пропускат се)</label>
                <input
                  id="si-header"
                  type="number"
                  min={0}
                  max={50}
                  className={inputClass}
                  value={mapping.headerRows}
                  onChange={(e) =>
                    setMapping((m) => ({
                      ...m,
                      headerRows: Math.max(0, Number(e.target.value) || 0),
                    }))
                  }
                />
              </div>
              {FIELDS.map(([key, label, required]) => (
                <div key={key} className="flex flex-col gap-1 text-xs text-fg-muted">
                  <label htmlFor={`si-${key}`}>{label}</label>
                  <select
                    id={`si-${key}`}
                    className={inputClass}
                    value={mapping[key] === null ? '' : String(mapping[key])}
                    onChange={(e) =>
                      setMapping((m) => ({
                        ...m,
                        [key]:
                          e.target.value === '' ? (required ? 0 : null) : Number(e.target.value),
                      }))
                    }
                  >
                    {required ? null : <option value="">— няма —</option>}
                    {Array.from({ length: width }, (_, i) => (
                      <option key={i} value={i}>
                        {letter(i)}
                        {header[i] ? `: ${header[i]}` : ''}
                      </option>
                    ))}
                  </select>
                </div>
              ))}
            </fieldset>
            <div className="mb-4 flex gap-2">
              <Button inline type="submit" variant="secondary" disabled={busy}>
                Преглед
              </Button>
              <Button
                inline
                type="button"
                disabled={
                  busy || !p || p.committed || p.problems.length > 0 || p.imported.length === 0
                }
                onClick={() => send('commit')}
              >
                {busy ? 'Момент…' : 'Внеси'}
              </Button>
            </div>
          </form>
        </>
      ) : null}

      {data ? (
        <>
          {p ? (
            <section aria-labelledby="si-result">
              <h2 id="si-result" className="mb-2 text-sm font-semibold">
                {p.committed
                  ? `Внесено: ${p.imported.length} ${p.imported.length === 1 ? 'ред' : 'реда'}.`
                  : `Ще бъдат внесени ${p.imported.length} ${p.imported.length === 1 ? 'ред' : 'реда'}.`}
                {p.duplicates.length ? ` Вече внесени (пропуснати): ${p.duplicates.length}.` : ''}
              </h2>
              {p.committed ? (
                <p role="status" className="mb-3 text-sm text-positive">
                  Извлечението е внесено. Отворете го от „Банка“, за да разнесете плащанията.
                </p>
              ) : null}
              {p.problems.length ? (
                <div role="alert" className="mb-3 rounded border border-negative p-3 text-sm">
                  <p className="mb-1 font-semibold text-negative">
                    Файлът не се внася, докато има грешки:
                  </p>
                  <ul className="list-disc pl-5">
                    {p.problems.map((x, i) => (
                      <li key={i}>{x.row ? `Ред ${x.row}: ${x.message}` : x.message}</li>
                    ))}
                  </ul>
                </div>
              ) : null}
              {p.imported.length ? (
                <table className="w-full border-collapse text-sm" aria-label="Редове за внос">
                  <thead>
                    <tr className="border-b border-line-strong text-left text-xs text-fg-muted">
                      <th className="px-2 py-1 font-normal">Ред</th>
                      <th className="px-2 py-1 font-normal">Дата</th>
                      <th className="px-2 py-1 font-normal">Контрагент</th>
                      <th className="px-2 py-1 font-normal">Основание</th>
                      <th className="px-2 py-1 text-right font-normal">Постъпление</th>
                      <th className="px-2 py-1 text-right font-normal">Плащане</th>
                    </tr>
                  </thead>
                  <tbody>
                    {p.imported.map((r) => (
                      <tr key={r.row} className="border-b border-line">
                        <td className="px-2 py-1 tabular-nums">{r.row}</td>
                        <td className="px-2 py-1 tabular-nums">{formatDate(r.date)}</td>
                        <td className="px-2 py-1">{r.counterparty}</td>
                        <td className="px-2 py-1">{r.description}</td>
                        <td className="px-2 py-1 text-right tabular-nums">
                          {r.amount.startsWith('-') ? '' : formatAmount(r.amount)}
                        </td>
                        <td className="px-2 py-1 text-right tabular-nums">
                          {r.amount.startsWith('-') ? formatAmount(r.amount.slice(1)) : ''}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              ) : null}
            </section>
          ) : null}
        </>
      ) : null}
    </div>
  );
}
