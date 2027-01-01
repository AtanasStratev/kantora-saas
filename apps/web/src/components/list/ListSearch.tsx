'use client';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useTransition, type FormEvent } from 'react';
import { Button, inputClass } from '../ui';

export type SearchChoice = { key: string; label: string; all: string; options: string[] };

/**
 * The search and the filters of a list. Enter shows the result and the cursor stays in the field;
 * the address keeps the query, so Back and a saved address work. Without scripts it is a plain form.
 */
export function ListSearch({
  label,
  values,
  keep,
  choices,
  scope,
  dateLabel,
  amounts,
  filtered,
}: {
  label: string;
  /** The query as in the address. */
  values: Record<string, string>;
  /** Parameters of the page that are not fields here. */
  keep: Record<string, string>;
  choices: SearchChoice[];
  scope: { year: boolean; month: string; wholeYear: string } | null;
  dateLabel: string | null;
  amounts: boolean;
  filtered: boolean;
}) {
  const router = useRouter();
  const form = useRef<HTMLFormElement>(null);
  const [pending, start] = useTransition();
  const key = JSON.stringify([values, scope?.year]);

  // The fields follow the address: after Back, „Изчисти“ or a link.
  useEffect(() => {
    for (const el of form.current?.elements ?? []) {
      if (!(el instanceof HTMLInputElement || el instanceof HTMLSelectElement)) continue;
      if (!el.name || el.type === 'hidden') continue;
      el.value = el.name === 'scope' ? (scope?.year ? 'year' : '') : (values[el.name] ?? '');
    }
    // `key` is the content of `values` and `scope`.
  }, [key]);

  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const p = new URLSearchParams();
    for (const [k, v] of new FormData(e.currentTarget)) {
      if (typeof v === 'string' && v.trim()) p.set(k, v.trim());
    }
    start(() => router.push(`?${p.toString()}`));
  }

  const input = `${inputClass} text-sm`;
  const field = 'flex flex-col gap-1 text-xs text-fg-muted';
  const more = Boolean(values.from || values.to || values.min || values.max);
  return (
    <form
      ref={form}
      role="search"
      aria-label={label}
      onSubmit={submit}
      className="flex flex-wrap items-end gap-3"
    >
      {Object.entries({ ...keep, ...(values.sort ? { sort: values.sort } : {}) }).map(([k, v]) => (
        <input key={k} type="hidden" name={k} value={v} />
      ))}
      <label className={field}>
        <span>
          Търсене <kbd className="rounded border border-line px-1">/</kbd>
        </span>
        <input
          type="search"
          name="q"
          data-list-search
          defaultValue={values.q}
          autoComplete="off"
          maxLength={200}
          className={`${input} w-60`}
        />
      </label>
      {scope ? (
        <label className={field}>
          Период
          <select name="scope" defaultValue={scope.year ? 'year' : ''} className={input}>
            <option value="">{scope.month}</option>
            <option value="year">{scope.wholeYear}</option>
          </select>
        </label>
      ) : null}
      {choices.map((c) => (
        <label key={c.key} className={field}>
          {c.label}
          <select name={c.key} defaultValue={values[c.key] ?? ''} className={`${input} max-w-52`}>
            <option value="">{c.all}</option>
            {c.options.map((o) => (
              <option key={o} value={o}>
                {o}
              </option>
            ))}
          </select>
        </label>
      ))}
      {dateLabel || amounts ? (
        <details open={more} className="text-sm [&[open]]:basis-auto">
          <summary className="cursor-pointer py-1.5 text-accent">
            {dateLabel && amounts ? 'Дата и сума' : dateLabel ? 'Дата' : 'Сума'}
          </summary>
          <div className="mt-1 flex flex-wrap items-end gap-3">
            {dateLabel ? (
              <>
                <label className={field}>
                  {dateLabel} от
                  <input type="date" name="from" defaultValue={values.from} className={input} />
                </label>
                <label className={field}>
                  {dateLabel} до
                  <input type="date" name="to" defaultValue={values.to} className={input} />
                </label>
              </>
            ) : null}
            {amounts ? (
              <>
                <label className={field}>
                  Сума от
                  <input
                    name="min"
                    inputMode="decimal"
                    autoComplete="off"
                    defaultValue={values.min}
                    className={`${input} w-28 text-right tabular-nums`}
                  />
                </label>
                <label className={field}>
                  Сума до
                  <input
                    name="max"
                    inputMode="decimal"
                    autoComplete="off"
                    defaultValue={values.max}
                    className={`${input} w-28 text-right tabular-nums`}
                  />
                </label>
              </>
            ) : null}
          </div>
        </details>
      ) : null}
      <Button inline variant="secondary" type="submit" disabled={pending}>
        Покажи
      </Button>
      {filtered ? (
        <button
          type="button"
          className="py-1.5 text-sm text-accent underline"
          onClick={() => {
            const p = new URLSearchParams({
              ...keep,
              ...(scope?.year ? { scope: 'year' } : {}),
              ...(values.sort ? { sort: values.sort } : {}),
            });
            start(() => router.push(`?${p.toString()}`));
          }}
        >
          Изчисти
        </button>
      ) : null}
    </form>
  );
}
