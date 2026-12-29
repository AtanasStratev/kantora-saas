import type { Page } from '@kantora/domain';
import Link from '@/components/Link';

/**
 * Which rows of a long table are shown and links to the others (ADR-0070). Plain links: Tab
 * and Enter work. Nothing is shown when everything fits on one page.
 */
export function Pager({
  of,
  what,
  keep = {},
  below = false,
}: {
  of: Omit<Page<unknown>, 'rows'>;
  /** What is counted: „статии“, „документа“. */
  what: string;
  /** The other query parameters of the page. */
  keep?: Record<string, string>;
  /** The second one, under the table: its own name for screen readers. */
  below?: boolean;
}) {
  if (of.pages === 1) return null;
  const n = (v: number) => v.toLocaleString('bg-BG');
  const link = (page: number, label: string, on: boolean) =>
    on ? (
      <Link
        className="rounded border border-line px-2 py-0.5"
        href={`?${new URLSearchParams({ ...keep, page: String(page) }).toString()}`}
      >
        {label}
      </Link>
    ) : (
      <span aria-hidden className="rounded border border-line px-2 py-0.5 text-fg-muted">
        {label}
      </span>
    );
  return (
    <nav
      aria-label={below ? 'Страници, под таблицата' : 'Страници'}
      className="my-2 flex flex-wrap items-center gap-2 text-sm"
    >
      {link(1, 'Първа', of.page > 1)}
      {link(of.page - 1, '← Предишна', of.page > 1)}
      <span className="tabular-nums">
        {n(of.first)}–{n(of.last)} от {n(of.total)} {what}
      </span>
      {link(of.page + 1, 'Следваща →', of.page < of.pages)}
      {link(of.pages, 'Последна', of.page < of.pages)}
    </nav>
  );
}
