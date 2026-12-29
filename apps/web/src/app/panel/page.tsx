import { formatDate, matchScore, subscriptionLabel } from '@kantora/domain';
import Link from '@/components/Link';
import { z } from 'zod';
import { Button, EmptyState, inputClass } from '@/components/ui';
import { requirePanel } from '@/lib/panel';

const Search = z.object({
  q: z.string().trim().max(100).optional().catch(undefined),
  show: z.enum(['due']).optional().catch(undefined),
});

const MAX_ROWS = 200;

/** Кантори: name, counts and subscription; never anything of the accounting. */
export default async function PanelPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const s = Search.parse(await searchParams);
  const { panel } = await requirePanel();
  const all = await panel.offices();
  const found = all.filter(
    (o) => (!s.q || matchScore(o.name, s.q) > 0) && (s.show !== 'due' || o.state !== 'ok'),
  );
  const rows = found.slice(0, MAX_ROWS);
  const th = 'px-2 py-1 font-normal';
  return (
    <div className="max-w-6xl">
      <h1 className="mb-1 text-xl font-semibold">Кантори</h1>
      <p className="mb-4 text-sm text-fg-muted">
        Показани {rows.length} от {all.length}.
        {found.length > MAX_ROWS ? ' Потърсете по име, за да видите останалите.' : ''} Данните на
        канторите не се виждат оттук.
      </p>
      <form action="/panel" role="search" className="mb-4 flex flex-wrap items-end gap-3">
        <div className="flex flex-col gap-1 text-xs text-fg-muted">
          <label htmlFor="q">Име</label>
          <input id="q" name="q" defaultValue={s.q ?? ''} className={`${inputClass} w-64`} />
        </div>
        <div className="flex flex-col gap-1 text-xs text-fg-muted">
          <label htmlFor="show">Абонамент</label>
          <select id="show" name="show" defaultValue={s.show ?? ''} className={inputClass}>
            <option value="">всички</option>
            <option value="due">изтекъл или спрян</option>
          </select>
        </div>
        <Button inline type="submit">
          Покажи
        </Button>
      </form>
      {rows.length === 0 ? (
        <EmptyState title="Няма такива кантори" next="Променете търсенето." />
      ) : (
        <table className="w-full border-collapse text-sm" aria-label="Кантори">
          <thead>
            <tr className="border-b border-line-strong text-left text-xs text-fg-muted">
              <th className={th}>Кантора</th>
              <th className={th}>Абонамент</th>
              <th className={th}>Срок до</th>
              <th className={th}>Последно плащане</th>
              <th className={`${th} text-right`}>Фирми</th>
              <th className={`${th} text-right`}>Хора</th>
              <th className={th}>От</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((o) => (
              <tr key={o.id} className="border-b border-line align-top">
                <td className="px-2 py-1 break-words">
                  <Link href={`/panel/offices/${o.id}`} className="text-accent underline">
                    {o.name}
                  </Link>
                  {o.deleteOn ? (
                    <span className="block text-xs text-warning">
                      изтриване на {formatDate(o.deleteOn)}
                    </span>
                  ) : null}
                </td>
                <td className={`px-2 py-1 ${o.state === 'ok' ? '' : 'text-warning'}`}>
                  {subscriptionLabel(o)}
                </td>
                <td className="px-2 py-1 tabular-nums">
                  {o.until ? formatDate(o.until) : 'без срок'}
                </td>
                <td className="px-2 py-1 tabular-nums">
                  {o.lastPaidOn ? formatDate(o.lastPaidOn) : '—'}
                </td>
                <td className="px-2 py-1 text-right tabular-nums">{o.companies}</td>
                <td className="px-2 py-1 text-right tabular-nums">{o.members}</td>
                <td className="px-2 py-1 tabular-nums">{formatDate(o.createdOn)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}
