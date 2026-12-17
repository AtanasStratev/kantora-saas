'use client';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { Button, ErrorText, Kbd, inputClass } from '@/components/ui';
import {
  copyMappingFrom,
  mapAccount,
  mapByPrefix,
  setFramework,
  setSizeCategory,
} from '../../fs-actions';

export type LineOption = { code: string; label: string; side: 'D' | 'C' };
type Statement = 'balance' | 'income';

const optionLabel = (o: LineOption) => `${o.code} ${o.label}`;

export function FrameworkSelect({ value, disabled }: { value: string; disabled: boolean }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor="fs-framework" className="text-xs text-fg-muted">
        Счетоводна рамка
      </label>
      <select
        id="fs-framework"
        className={inputClass}
        value={value}
        disabled={disabled || busy}
        onChange={async (e) => {
          setBusy(true);
          const r = await setFramework(e.target.value);
          setBusy(false);
          setError(r.error ?? '');
          // The statements shown follow the framework: drop a ?set= of the old one.
          router.replace('/year-end/statements');
          router.refresh();
        }}
      >
        <option value="nas">НСС</option>
        <option value="ifrs">МСФО</option>
      </select>
      <ErrorText>{error}</ErrorText>
    </div>
  );
}

export function CategorySelect({
  value,
  options,
  disabled,
}: {
  value: string;
  options: [string, string][];
  disabled: boolean;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor="fs-category" className="text-xs text-fg-muted">
        Категория на предприятието (ЗСч, чл. 19)
      </label>
      <select
        id="fs-category"
        className={inputClass}
        value={value}
        disabled={disabled || busy}
        onChange={async (e) => {
          setBusy(true);
          const r = await setSizeCategory(e.target.value);
          setBusy(false);
          setError(r.error ?? '');
          router.refresh();
        }}
      >
        <option value="">— не е избрана —</option>
        {options.map(([v, l]) => (
          <option key={v} value={v}>
            {l}
          </option>
        ))}
      </select>
      <ErrorText>{error}</ErrorText>
    </div>
  );
}

function LineSelect({
  id,
  label,
  value,
  options,
  onChange,
  empty,
  disabled,
}: {
  id: string;
  label: string;
  value: string;
  options: LineOption[];
  onChange: (v: string) => void;
  empty: string;
  disabled?: boolean;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <label htmlFor={id} className="text-xs text-fg-muted">
        {label}
      </label>
      <select
        id={id}
        className={`${inputClass} max-w-full`}
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value)}
      >
        <option value="">{empty}</option>
        {options.map((o) => (
          <option key={o.code} value={o.code}>
            {optionLabel(o)}
          </option>
        ))}
      </select>
    </div>
  );
}

/** The articles on the other side: where a position with the opposite balance goes. */
const otherSide = (options: LineOption[], line: string) => {
  const side = options.find((o) => o.code === line)?.side;
  return side ? options.filter((o) => o.side !== side) : [];
};

export function PrefixMapForm({
  options,
  set,
}: {
  options: Record<Statement, LineOption[]>;
  set: 'nas' | 'ifrs';
}) {
  const router = useRouter();
  const [statement, setStatement] = useState<Statement>('balance');
  const [prefixes, setPrefixes] = useState('');
  const [line, setLine] = useState('');
  const [reverse, setReverse] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  async function submit() {
    setBusy(true);
    const r = await mapByPrefix({ set, statement, prefixes, line, reverse });
    setBusy(false);
    if (r.error !== undefined) {
      setError(r.error);
      setNote('');
      return;
    }
    setError('');
    setNote(`Променени сметки: ${r.changed}.`);
    setPrefixes('');
    router.refresh();
  }
  return (
    <form
      className="mb-4 rounded border border-line bg-surface-raised p-4"
      aria-label="Съпоставяне по начало на номера"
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
      <div className="mb-3 grid gap-3 md:grid-cols-[12rem_10rem_1fr]">
        <div className="flex flex-col gap-1">
          <label htmlFor="map-statement" className="text-xs text-fg-muted">
            Отчет
          </label>
          <select
            id="map-statement"
            className={inputClass}
            value={statement}
            onChange={(e) => {
              setStatement(e.target.value as Statement);
              setLine('');
              setReverse('');
            }}
          >
            <option value="balance">Баланс</option>
            <option value="income">Приходи и разходи</option>
          </select>
        </div>
        <div className="flex flex-col gap-1">
          <label htmlFor="map-prefixes" className="text-xs text-fg-muted">
            Сметки, които започват с
          </label>
          <input
            id="map-prefixes"
            className={inputClass}
            value={prefixes}
            placeholder="напр. 60, 61"
            onChange={(e) => setPrefixes(e.target.value)}
          />
        </div>
        <LineSelect
          id="map-line"
          label="Ред"
          value={line}
          options={options[statement]}
          empty="— изберете —"
          onChange={(v) => {
            setLine(v);
            setReverse('');
          }}
        />
      </div>
      {statement === 'balance' ? (
        <div className="mb-3">
          <LineSelect
            id="map-reverse"
            label="Ред при обратно салдо по контрагент (по желание)"
            value={reverse}
            options={otherSide(options.balance, line)}
            empty="— същият ред, с минус —"
            disabled={!line}
            onChange={setReverse}
          />
        </div>
      ) : null}
      <ErrorText>{error}</ErrorText>
      <div className="flex flex-wrap items-center gap-3">
        <Button inline type="submit" disabled={busy}>
          {busy ? 'Записване…' : 'Съпостави'} <Kbd>Ctrl</Kbd>+<Kbd>Enter</Kbd>
        </Button>
        {note ? (
          <span className="text-sm text-fg-muted" role="status">
            {note}
          </span>
        ) : null}
      </div>
    </form>
  );
}

export function CopyMappingForm({ companies }: { companies: { id: string; name: string }[] }) {
  const router = useRouter();
  const [companyId, setCompanyId] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  return (
    <form
      className="mb-4 flex flex-wrap items-end gap-3"
      aria-label="Копиране от друга фирма"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        const r = await copyMappingFrom(companyId);
        setBusy(false);
        if (r.error !== undefined) {
          setError(r.error);
          setNote('');
          return;
        }
        setError('');
        setNote(`Копирани: ${r.copied}.`);
        router.refresh();
      }}
    >
      <div className="flex flex-col gap-1">
        <label htmlFor="copy-from" className="text-xs text-fg-muted">
          Предложение от друга фирма на кантората (само за сметките без ред)
        </label>
        <select
          id="copy-from"
          className={inputClass}
          value={companyId}
          onChange={(e) => setCompanyId(e.target.value)}
        >
          <option value="">— изберете —</option>
          {companies.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>
      </div>
      <Button inline variant="secondary" type="submit" disabled={busy || !companyId}>
        {busy ? 'Копиране…' : 'Копирай'}
      </Button>
      {note ? (
        <span className="text-sm text-fg-muted" role="status">
          {note}
        </span>
      ) : null}
      <ErrorText>{error}</ErrorText>
    </form>
  );
}

export function AccountLines({
  statement,
  accountId,
  account,
  line,
  reverse,
  options,
  disabled,
  set,
}: {
  statement: Statement;
  accountId: string;
  account: string;
  line: string;
  reverse: string;
  options: LineOption[];
  disabled: boolean;
  set: 'nas' | 'ifrs';
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function save(l: string, r: string) {
    setBusy(true);
    const res = await mapAccount({ set, statement, accountId, line: l, reverse: r });
    setBusy(false);
    setError(res.error ?? '');
    router.refresh();
  }
  return (
    <div className="grid gap-2 md:grid-cols-2">
      <LineSelect
        id={`line-${accountId}`}
        label={`${account}: ред`}
        value={line}
        options={options}
        empty="— без ред —"
        disabled={disabled || busy}
        onChange={(v) => void save(v, '')}
      />
      {statement === 'balance' ? (
        <LineSelect
          id={`reverse-${accountId}`}
          label="при обратно салдо"
          value={reverse}
          options={otherSide(options, line)}
          empty="— същият ред —"
          disabled={disabled || busy || !line}
          onChange={(v) => void save(line, v)}
        />
      ) : null}
      <ErrorText>{error}</ErrorText>
    </div>
  );
}
