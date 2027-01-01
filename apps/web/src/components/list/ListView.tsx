import { hiddenColumns, withUser } from '@kantora/db';
import {
  applyList,
  formatAmount,
  isFiltered,
  listOptions,
  listParams,
  listText,
  listTotals,
  pageOf,
  readListQuery,
  visibleColumns,
  type ListColumn,
} from '@kantora/domain';
import type { ReactNode } from 'react';
import { appPool } from '@/lib/db';
import type { ListId } from '@/lib/lists/defs';
import type { ListParams, LoadedList } from '@/lib/lists/load';
import { currentSession } from '@/lib/session';
import Link from '../Link';
import { Pager } from '../Pager';
import { ColumnPicker } from './ColumnPicker';
import { ListSearch } from './ListSearch';

const right = <T,>(c: ListColumn<T>) => c.kind === 'amount' || c.kind === 'count';
const tabular = <T,>(c: ListColumn<T>) => c.kind !== 'text';

/**
 * A list with search, filters, sorting, choice of columns, totals and a file of exactly what is
 * seen (ADR-0080). `cells` draws what is more than text: links, badges, fields.
 */
export async function ListView<T extends { id: string }>({
  list,
  params,
  label,
  what,
  cells = {},
  action,
  rowClass,
  exportParams = {},
  empty,
}: {
  list: LoadedList<T>;
  params: ListParams;
  /** Name of the table. */
  label: string;
  /** What is counted: „документа“, „статии“. */
  what: string;
  cells?: Record<string, ((row: NoInfer<T>) => ReactNode) | undefined>;
  /** A last column of buttons: not data, so neither hidden nor in the file. */
  action?: ((row: NoInfer<T>) => ReactNode) | undefined;
  rowClass?: (row: NoInfer<T>) => string;
  /** What the file needs besides the address, e.g. the id of the statement. */
  exportParams?: Record<string, string>;
  /** Shown when there are no rows at all. */
  empty: ReactNode;
}) {
  const { def, rows, keep, scope } = list;
  const yearLink = (extra: Record<string, string>) =>
    scope && !scope.year ? (
      <Link
        className="text-accent underline"
        href={`?${new URLSearchParams({ ...keep, ...extra, scope: 'year' }).toString()}`}
      >
        Покажи {scope.wholeYear}
      </Link>
    ) : null;
  if (rows.length === 0 && !scope?.year) {
    return (
      <>
        {empty}
        <p className="mt-2 text-center text-sm">{yearLink({})}</p>
      </>
    );
  }
  const session = await currentSession();
  const hidden = session
    ? await withUser(appPool, session.user.id, (c) => hiddenColumns(c, session.user.id, def.id))
    : [];
  const query = readListQuery(def, params);
  const columns = visibleColumns(def, hidden);
  const found = applyList(def, rows, query);
  const shown = pageOf(found, params.page);
  const filtered = isFiltered(query);
  const q = listParams(query);
  const address = { ...keep, ...q };
  const n = (v: number) => v.toLocaleString('bg-BG');

  const sortLink = (key: string) => {
    const desc = query.sort?.key === key && !query.sort.desc;
    return `?${new URLSearchParams({ ...address, sort: `${desc ? '-' : ''}${key}` }).toString()}`;
  };
  const file = (format: string) =>
    `/export/list/${def.id satisfies string as ListId}?${new URLSearchParams({
      format,
      ...address,
      ...exportParams,
      ...(hidden.length ? { hide: hidden.join(',') } : {}),
    }).toString()}`;
  const firstTotal = columns.findIndex((c) => c.total);
  const totals = firstTotal > 0 ? listTotals(def, found) : [];
  const exportClass = 'rounded border border-line px-2 py-0.5 text-sm';

  return (
    <section aria-label={label}>
      <ListSearch
        label={`Търсене в „${label}“`}
        values={q}
        keep={Object.fromEntries(Object.entries(keep).filter(([k]) => k !== 'scope'))}
        choices={(def.choices ?? []).map((c) => ({
          key: c.key,
          label: c.label,
          all: c.all,
          options: listOptions(c, rows, query),
        }))}
        scope={scope}
        dateLabel={def.columns.find((c) => c.key === def.dateKey)?.header ?? null}
        amounts={def.columns.some((c) => c.kind === 'amount')}
        filtered={filtered}
      />
      <div className="my-2 flex flex-wrap items-center justify-between gap-3">
        {query.problems.length ? (
          <p role="alert" className="text-sm text-negative">
            {query.problems.join(' ')} Поправете филтъра, за да видите редовете.
          </p>
        ) : (
          <p role="status" className="text-sm text-fg-muted">
            {filtered ? `Намерени ${n(found.length)} от ${n(rows.length)} ${what}` : null}
          </p>
        )}
        <div className="ml-auto flex items-center gap-2">
          <ColumnPicker
            list={def.id}
            columns={def.columns
              .filter((c) => !c.fixed)
              .map((c) => ({ key: c.key, header: c.header }))}
            hidden={hidden}
          />
          {found.length ? (
            <span className="flex items-center gap-2" role="group" aria-label="Износ на показаното">
              <a className={exportClass} href={file('xlsx')} download>
                Excel
              </a>
              <a className={exportClass} href={file('pdf')} download>
                PDF
              </a>
            </span>
          ) : null}
        </div>
      </div>
      {found.length === 0 ? (
        query.problems.length ? null : (
          <div className="rounded border border-dashed border-line-strong p-6 text-center">
            <p className="font-medium">Нищо не е намерено</p>
            <p className="mt-1 text-sm text-fg-muted">
              Проверете думите и филтрите
              {scope && !scope.year ? ' или потърсете в годината. ' : '.'} {yearLink(q)}
            </p>
          </div>
        )
      ) : (
        <>
          <Pager of={shown} what={what} keep={address} />
          <table className="w-full border-collapse text-sm" aria-label={label}>
            <thead>
              <tr className="border-b border-line-strong text-left text-xs text-fg-muted">
                {columns.map((c) => {
                  const on = query.sort?.key === c.key ? query.sort : null;
                  return (
                    <th
                      key={c.key}
                      scope="col"
                      aria-sort={on ? (on.desc ? 'descending' : 'ascending') : undefined}
                      className={`px-2 pb-1 font-normal ${right(c) ? 'text-right' : ''}`}
                    >
                      <Link
                        href={sortLink(c.key)}
                        className={`inline-block min-h-6 py-1 whitespace-nowrap hover:underline ${on ? 'font-semibold text-fg' : ''}`}
                      >
                        {c.header}
                        {on ? <span aria-hidden>{on.desc ? ' ▼' : ' ▲'}</span> : null}
                      </Link>
                    </th>
                  );
                })}
                {action ? (
                  <th scope="col" className="px-2 py-1 font-normal">
                    <span className="sr-only">Действия</span>
                  </th>
                ) : null}
              </tr>
            </thead>
            <tbody>
              {shown.rows.map((r) => (
                <tr key={r.id} className={`border-b border-line ${rowClass?.(r) ?? ''}`}>
                  {columns.map((c) => (
                    <td
                      key={c.key}
                      className={`px-2 py-1 ${right(c) ? 'text-right whitespace-nowrap' : ''} ${tabular(c) ? 'tabular-nums' : ''}`}
                    >
                      {cells[c.key]?.(r) ??
                        (listText(c, r) ||
                          (c.kind === 'amount' ? '' : <span className="text-fg-muted">—</span>))}
                    </td>
                  ))}
                  {action ? <td className="px-2 py-1">{action(r)}</td> : null}
                </tr>
              ))}
            </tbody>
            {totals.length ? (
              <tfoot>
                {totals.map((t) => (
                  <tr key={t.group} className="font-semibold">
                    <td className="px-2 py-1" colSpan={firstTotal}>
                      Общо{t.group ? ` ${t.group}` : ''} ({n(t.count)})
                    </td>
                    {columns.slice(firstTotal).map((c) => (
                      <td
                        key={c.key}
                        className="px-2 py-1 text-right whitespace-nowrap tabular-nums"
                      >
                        {t.sums[c.key] === undefined ? '' : formatAmount(t.sums[c.key] ?? '0')}
                      </td>
                    ))}
                    {action ? <td /> : null}
                  </tr>
                ))}
              </tfoot>
            ) : null}
          </table>
          <Pager below of={shown} what={what} keep={address} />
        </>
      )}
    </section>
  );
}
