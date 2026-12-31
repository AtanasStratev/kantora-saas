import { auditTime, can, formatDate } from '@kantora/domain';
import { exportHistory, withTenant, type ExportHistoryRow } from '@kantora/db';
import { EmptyState } from '@/components/ui';
import { getAppContext } from '@/lib/context';
import { appPool } from '@/lib/db';
import { AskForDeletion, CancelDeletion } from './DeleteOffice';
import { ExportForm } from './ExportForm';
import { allowed } from '@/lib/allowed';

const RUNNING_MS = 30 * 60 * 1000;
const isRunning = (r: ExportHistoryRow) =>
  !r.finishedAt && Date.now() - r.createdAt.getTime() < RUNNING_MS;

function size(bytes: string): string {
  const n = Number(bytes);
  return n < 1_000_000
    ? `${Math.max(1, Math.round(n / 1000))} KB`
    : `${(n / 1_000_000).toFixed(1).replace('.', ',')} MB`;
}

/** Експорт и изтриване (ADR-0068): the data can always be taken; deletion only by the owner. */
export default async function DataPage() {
  const ctx = await getAppContext();
  const role = ctx.office?.role;
  if (!ctx.office || !allowed(role, 'data.export')) {
    return (
      <EmptyState
        title="Нямате достъп до експорта на данни"
        next="Данните свалят собственикът на кантората и главният счетоводител."
      />
    );
  }
  const owner = can(role, 'office.delete');
  const history = await withTenant(
    appPool,
    { userId: ctx.user.id, officeId: ctx.office.id },
    exportHistory,
  );
  const deletion = ctx.deletion;
  return (
    <div className="max-w-4xl">
      <h1 className="mb-1 text-xl font-semibold">Експорт на данни</h1>
      <p className="mb-4 max-w-3xl text-sm">
        Един файл ZIP с всичко: оборотни ведомости, главни книги, регистри, дневници по ДДС и
        ведомости в Excel, и всички записи в CSV за друга програма.{' '}
        {owner
          ? 'В него има ЕГН, банкови сметки и заплати в четим вид. Пазете го като ведомост.'
          : 'Вашият експорт е без данни за служители и заплати. Пълния сваля собственикът.'}
      </p>
      {ctx.companies.length === 0 && !owner ? (
        <EmptyState
          title="Още нямате достъп до фирми"
          next="Собственикът на кантората дава достъп от страницата „Екип“."
        />
      ) : (
        <ExportForm
          companies={ctx.companies.map((c) => ({ id: c.id, name: c.name }))}
          selected={ctx.company?.id ?? null}
          wholeOffice={owner}
          running={history[0] ? isRunning(history[0]) : false}
          finished={history.filter((r) => r.finishedAt).map((r) => r.id)}
        />
      )}

      <h2 className="mt-8 mb-2 font-semibold">Свалени досега</h2>
      {history.length === 0 ? (
        <p className="text-sm text-fg-muted">Още нищо не е сваляно.</p>
      ) : (
        <table className="w-full border-collapse text-sm" aria-label="Свалени досега">
          <thead>
            <tr className="border-b border-line-strong text-left text-xs text-fg-muted">
              <th className="px-2 py-1 font-normal">Кога</th>
              <th className="px-2 py-1 font-normal">Кой</th>
              <th className="px-2 py-1 font-normal">Какво</th>
              <th className="px-2 py-1 font-normal">Резултат</th>
            </tr>
          </thead>
          <tbody>
            {history.map((r) => (
              <tr key={r.id} className="border-b border-line">
                <td className="px-2 py-1 tabular-nums">{auditTime(r.createdAt)}</td>
                <td className="px-2 py-1">{r.person ?? 'бивш потребител'}</td>
                <td className="px-2 py-1">
                  {r.isOffice ? 'Цялата кантора' : (r.company ?? 'фирма без достъп')}
                  {r.scope === 'accounting' ? (
                    <span className="block text-xs text-fg-muted">без служители и заплати</span>
                  ) : null}
                </td>
                <td className="px-2 py-1">
                  {r.finishedAt && r.bytes ? (
                    `готов, ${size(r.bytes)}`
                  ) : isRunning(r) ? (
                    <span className="text-fg-muted">сваля се…</span>
                  ) : (
                    <span className="text-warning">прекъснат</span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      {owner ? (
        <section className="mt-10 border-t border-line pt-6" aria-labelledby="delete-title">
          <h2 id="delete-title" className="mb-2 font-semibold">
            Изтриване на кантората
          </h2>
          {deletion ? (
            <>
              <p className="mb-3 max-w-3xl text-sm">
                {deletion.started
                  ? 'Изтриването започна и вече не може да се откаже.'
                  : `Поискано на ${auditTime(deletion.requestedAt)}. На ${formatDate(deletion.deleteOn)} г. всичко се изтрива завинаги. Дотогава данните се четат и свалят, но не се променят.`}
              </p>
              {deletion.started ? null : <CancelDeletion />}
            </>
          ) : (
            <>
              <ol className="mb-4 max-w-3xl list-decimal pl-5 text-sm">
                <li>Свалете цялата кантора и дайте на всяка фирма нейната папка.</li>
                <li>
                  Поискайте изтриването. Кантората става само за четене и 90 дни можете да се
                  откажете.
                </li>
                <li>
                  После всичко се изтрива завинаги. Остават само акаунтите на хората: име и имейл за
                  вход.
                </li>
              </ol>
              <p className="mb-4 max-w-3xl text-sm">
                Законът задължава фирмите да пазят счетоводните регистри 10 години и ведомостите 50
                години. След изтриването данните са само у тях.
              </p>
              <AskForDeletion office={ctx.office.name} />
            </>
          )}
        </section>
      ) : null}
    </div>
  );
}
