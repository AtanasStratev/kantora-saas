import Link from '@/components/Link';
import { z } from 'zod';
import { requirePanel } from '@/lib/panel';
import { PanelHistory } from '../PanelHistory';

const Before = z
  .string()
  .regex(/^\d{1,18}$/)
  .optional()
  .catch(undefined);

export default async function PanelLogPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const before = Before.parse((await searchParams).before);
  const { panel } = await requirePanel();
  const { rows, next } = await panel.history(before ? { before } : {});
  return (
    <div className="max-w-6xl">
      <h1 className="mb-1 text-xl font-semibold">Журнал на панела</h1>
      <p className="mb-4 text-sm text-fg-muted">
        Всичко, направено оттук. Не се променя и не се изтрива.
      </p>
      <PanelHistory rows={rows} withOffice />
      <nav aria-label="Страници" className="mt-3 flex gap-4 text-sm">
        {before ? (
          <Link className="text-accent underline" href="/panel/log">
            ← Най-новите
          </Link>
        ) : null}
        {next ? (
          <Link className="text-accent underline" href={`/panel/log?before=${next}`}>
            По-стари →
          </Link>
        ) : null}
      </nav>
    </div>
  );
}
