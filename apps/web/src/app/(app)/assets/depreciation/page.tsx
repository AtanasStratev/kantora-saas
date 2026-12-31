import { can, formatAmount } from '@kantora/domain';
import { depreciationPreview, depreciationRuns } from '@kantora/db';
import Link from '@/components/Link';
import { EmptyState } from '@/components/ui';
import { getAppContext } from '@/lib/context';
import { appPool } from '@/lib/db';
import { periodLabel } from '@/lib/period';
import { AccrueButton, UndoButton } from './DepreciationActions';
import { allowed } from '@/lib/allowed';

/**
 * ДМА: месечно начисляване на амортизациите (ADR-0033) за избрания период (Alt+P). Shows
 * what will be posted per asset and the entry by groups; posting recomputes it in the same
 * transaction as the entry.
 */
export default async function DepreciationPage({
  searchParams,
}: {
  searchParams: Promise<{ posted?: string; undone?: string }>;
}) {
  const { posted, undone } = await searchParams;
  const ctx = await getAppContext();
  const role = ctx.office?.role;
  if (!ctx.office || !ctx.company || !ctx.period) {
    return (
      <EmptyState title="Изберете фирма и период" next="Смяна на фирма:" shortcut="Ctrl+Shift+K" />
    );
  }
  if (!allowed(role, 'accounting.view')) {
    return (
      <EmptyState
        title="Нямате достъп до счетоводството"
        next="Обърнете се към собственика на кантората."
      />
    );
  }
  const tenant = { userId: ctx.user.id, officeId: ctx.office.id, companyId: ctx.company.id };
  const [pv, runs] = await Promise.all([
    depreciationPreview(appPool, tenant, ctx.period.id),
    depreciationRuns(appPool, tenant),
  ]);
  if (!pv) return <EmptyState title="Периодът не е намерен" next="Изберете период с Alt+P." />;
  const label = periodLabel(pv.period);
  const cur = pv.period.currency;
  const canPost = can(role, 'accounting.post');
  const catchUp = pv.lines.some((l) => l.months > 1);
  const justPosted = posted !== undefined && pv.run?.entryId === posted;

  return (
    <section className="max-w-5xl">
      <p className="mb-2 text-sm">
        <Link className="text-accent underline" href="/assets">
          ← Регистър на активите
        </Link>
      </p>
      <h1 className="mb-1 text-xl font-semibold">Начисляване на амортизациите</h1>
      <p className="mb-4 text-sm text-fg-muted">
        {ctx.company.name} · {label} · в {cur}. По счетоводния план на всеки актив (СС 4); друг
        месец: Alt+P.
      </p>

      {justPosted && pv.run ? (
        <p role="status" className="mb-3 text-sm text-positive">
          Амортизациите са начислени:{' '}
          <Link className="text-accent underline" href={`/journal/${pv.run.entryId}`}>
            статия № {pv.run.number}
          </Link>
          .
        </p>
      ) : null}
      {undone ? (
        <p role="status" className="mb-3 text-sm text-positive">
          Начисляването е отменено със сторно.
        </p>
      ) : null}

      {pv.run ? (
        <div className="mb-6 rounded border border-line bg-surface-raised p-4 text-sm">
          <p>
            За {label} амортизациите са начислени:{' '}
            <Link className="text-accent underline" href={`/journal/${pv.run.entryId}`}>
              статия № {pv.run.number}
            </Link>
            , общо {formatAmount(pv.run.total)} {cur}.
          </p>
          {canPost && !pv.period.locked && !pv.later ? (
            <UndoButton runId={pv.run.id} label={label} />
          ) : null}
          {pv.later ? (
            <p className="mt-2 text-fg-muted">
              Отмяната започва от последния начислен месец ({periodLabel(pv.later)}).
            </p>
          ) : null}
        </div>
      ) : pv.later ? (
        <p role="note" className="mb-4 text-sm text-warning">
          Вече има начисляване за {periodLabel(pv.later)}: по-ранен месец не може да се начисли след
          него.
        </p>
      ) : pv.lines.length === 0 ? (
        <EmptyState
          title="Няма амортизации за този месец"
          next="Амортизира се от месеца след въвеждането в употреба, докато планът свърши."
        />
      ) : (
        <>
          <table className="mb-4 w-full border-collapse text-sm" aria-label="Амортизации по активи">
            <thead>
              <tr className="border-b border-line-strong text-left text-xs text-fg-muted">
                <th className="w-20 px-2 py-1 font-normal">Инв. №</th>
                <th className="px-2 py-1 font-normal">Актив</th>
                <th className="px-2 py-1 font-normal">Група</th>
                <th className="w-24 px-2 py-1 text-right font-normal">Месеци</th>
                <th className="w-36 px-2 py-1 text-right font-normal">Сума, {cur}</th>
              </tr>
            </thead>
            <tbody>
              {pv.lines.map((l) => (
                <tr
                  key={l.assetId}
                  className="border-b border-line"
                  data-testid={`dep-${l.inventoryNo}`}
                >
                  <td className="px-2 py-1 tabular-nums">{l.inventoryNo}</td>
                  <td className="px-2 py-1">
                    <Link className="text-accent underline" href={`/assets/${l.assetId}/plan`}>
                      {l.name}
                    </Link>
                  </td>
                  <td className="px-2 py-1">{l.groupName}</td>
                  <td
                    className={`px-2 py-1 text-right tabular-nums ${l.months > 1 ? 'font-semibold text-warning' : ''}`}
                  >
                    {l.months}
                  </td>
                  <td className="px-2 py-1 text-right tabular-nums">{formatAmount(l.amount)}</td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr className="border-t-2 border-line-strong font-semibold">
                <td colSpan={4} className="px-2 py-1 text-right">
                  Общо
                </td>
                <td className="px-2 py-1 text-right tabular-nums" data-testid="dep-total">
                  {formatAmount(pv.total)}
                </td>
              </tr>
            </tfoot>
          </table>
          {catchUp ? (
            <p role="note" className="mb-4 text-sm text-warning">
              Някои активи не са амортизирани за предходни месеци: сумата им наваксва и тях (колона
              „Месеци“). Ако това не е желано, начислете първо пропуснатите месеци.
            </p>
          ) : null}

          <h2 className="mb-1 font-semibold">Статия</h2>
          <table className="mb-4 w-full border-collapse text-sm" aria-label="Статия по групи">
            <thead>
              <tr className="border-b border-line-strong text-left text-xs text-fg-muted">
                <th className="px-2 py-1 font-normal">Група</th>
                <th className="w-24 px-2 py-1 font-normal">Дт</th>
                <th className="w-24 px-2 py-1 font-normal">Кт</th>
                <th className="w-36 px-2 py-1 text-right font-normal">Сума, {cur}</th>
              </tr>
            </thead>
            <tbody>
              {pv.groups.map((g) => (
                <tr
                  key={`${g.groupName}|${g.expenseAccountId}|${g.depreciationAccountId}`}
                  className="border-b border-line"
                >
                  <td className="px-2 py-1">{g.groupName}</td>
                  <td className="px-2 py-1 tabular-nums">{g.expenseCode}</td>
                  <td className="px-2 py-1 tabular-nums">{g.depreciationCode}</td>
                  <td className="px-2 py-1 text-right tabular-nums">{formatAmount(g.amount)}</td>
                </tr>
              ))}
            </tbody>
          </table>

          {pv.period.locked ? (
            <p className="text-sm text-fg-muted">Периодът е заключен.</p>
          ) : canPost ? (
            <AccrueButton periodId={pv.period.id} label={label} />
          ) : null}
        </>
      )}

      {runs.length > 0 ? (
        <section className="mt-6">
          <h2 className="mb-1 font-semibold">Начисления</h2>
          <table className="w-full border-collapse text-sm" aria-label="Начисления">
            <thead>
              <tr className="border-b border-line-strong text-left text-xs text-fg-muted">
                <th className="px-2 py-1 font-normal">Месец</th>
                <th className="px-2 py-1 font-normal">Статия</th>
                <th className="w-24 px-2 py-1 text-right font-normal">Активи</th>
                <th className="w-40 px-2 py-1 text-right font-normal">Сума</th>
                <th className="px-2 py-1 font-normal">Състояние</th>
              </tr>
            </thead>
            <tbody>
              {runs.map((r) => (
                <tr key={r.id} className="border-b border-line">
                  <td className="px-2 py-1">{periodLabel(r)}</td>
                  <td className="px-2 py-1 tabular-nums">№ {r.number}</td>
                  <td className="px-2 py-1 text-right tabular-nums">{r.assets}</td>
                  <td className="px-2 py-1 text-right tabular-nums">
                    {formatAmount(r.total)} {r.currency}
                  </td>
                  <td className={`px-2 py-1 ${r.reversedBy === null ? '' : 'text-fg-muted'}`}>
                    {r.reversedBy === null ? 'осчетоводено' : `отменено (сторно № ${r.reversedBy})`}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      ) : null}
    </section>
  );
}
