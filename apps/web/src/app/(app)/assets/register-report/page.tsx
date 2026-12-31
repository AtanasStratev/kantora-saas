import { formatAmount, formatDate } from '@kantora/domain';
import { assetRegister } from '@kantora/db';
import Link from '@/components/Link';
import { ExportLinks } from '@/components/ExportLinks';
import { EmptyState } from '@/components/ui';
import { getAppContext } from '@/lib/context';
import { appPool } from '@/lib/db';
import { periodLabel } from '@/lib/period';
import { allowed } from '@/lib/allowed';

/**
 * Регистър на ДМА към края на избрания месец, равнен с главната книга (ADR-0037): сметките
 * на активите и на амортизациите срещу стойностите в регистъра.
 */
export default async function AssetRegisterReportPage() {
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
  const r = await assetRegister(appPool, tenant, ctx.period.id);
  if (!r)
    return (
      <EmptyState title="Периодът не е намерен" next="Изберете друг период:" shortcut="Alt+P" />
    );
  const cur = r.period.currency;
  const off = r.reconciliation.filter((x) => x.difference !== '0.00');
  const missed = r.rows.filter((x) => x.unposted !== null);

  return (
    <section>
      <p className="mb-2 text-sm">
        <Link href="/assets" className="text-accent underline">
          ← Регистър на активите
        </Link>
      </p>
      <div className="mb-1 flex flex-wrap items-center gap-3">
        <h1 className="text-xl font-semibold">
          Регистър на ДМА към {formatDate(r.period.endDate)}
        </h1>
        <span className="ml-auto">
          {r.rows.length > 0 ? <ExportLinks report="asset-register" params={{}} /> : null}
        </span>
      </div>
      <p className="mb-4 text-sm text-fg-muted">
        {periodLabel(ctx.period)} · в {cur} · амортизацията е начислената в книгите (поетата при
        вноса и месечните начисления). Друг месец: <kbd>Alt</kbd>+<kbd>P</kbd>.
      </p>

      <h2 className="mb-2 font-semibold" id="rec">
        Равняване с главната книга
      </h2>
      <div
        role="status"
        className={`mb-2 rounded border px-3 py-2 text-sm ${off.length === 0 ? 'border-line' : 'border-negative text-negative'}`}
      >
        {off.length === 0
          ? 'Регистърът се равнява със сметките на активите и на амортизациите.'
          : `Разлика с главната книга по ${off.map((x) => x.code).join(', ')}: проверете статиите по тези сметки, които не идват от регистъра.`}
      </div>
      <table className="mb-6 text-sm" aria-labelledby="rec">
        <thead>
          <tr className="border-b border-line text-left text-fg-muted">
            <th className="py-1 pr-4 font-normal">Сметка</th>
            <th className="py-1 pr-4 font-normal">Вид</th>
            <th className="py-1 pr-4 text-right font-normal">Регистър</th>
            <th className="py-1 pr-4 text-right font-normal">Главна книга</th>
            <th className="py-1 text-right font-normal">Разлика</th>
          </tr>
        </thead>
        <tbody>
          {r.reconciliation.map((x) => (
            <tr key={x.code} className="border-b border-line">
              <td className="py-1 pr-4">
                {x.code} {x.name}
              </td>
              <td className="py-1 pr-4">
                {x.kind === 'asset' ? 'актив (Дт салдо)' : 'амортизация (Кт салдо)'}
              </td>
              <td className="py-1 pr-4 text-right tabular-nums">{formatAmount(x.register)}</td>
              <td className="py-1 pr-4 text-right tabular-nums">{formatAmount(x.ledger)}</td>
              <td
                className={`py-1 text-right tabular-nums ${x.difference === '0.00' ? '' : 'font-semibold text-negative'}`}
              >
                {formatAmount(x.difference)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>

      {missed.length > 0 ? (
        <p className="mb-2 text-sm">
          По плана има неначислена амортизация до този месец за {missed.length}{' '}
          {missed.length === 1 ? 'актив' : 'актива'}:{' '}
          <Link href="/assets/depreciation" className="text-accent underline">
            Начисляване
          </Link>
          .
        </p>
      ) : null}
      {r.rows.length === 0 ? (
        <EmptyState title="Няма активи в регистъра към тази дата" next="Нов актив или внос:" />
      ) : (
        <table className="w-full text-sm" aria-label="Активи">
          <thead>
            <tr className="border-b border-line text-left text-fg-muted">
              <th className="py-1 pr-3 font-normal">Инв. №</th>
              <th className="py-1 pr-3 font-normal">Наименование</th>
              <th className="py-1 pr-3 font-normal">Група</th>
              <th className="py-1 pr-3 font-normal">Сметки</th>
              <th className="py-1 pr-3 text-right font-normal">Отчетна стойност</th>
              <th className="py-1 pr-3 text-right font-normal">Амортизация</th>
              <th className="py-1 pr-3 text-right font-normal">Балансова стойност</th>
              <th className="py-1 text-right font-normal">Неначислено по плана</th>
            </tr>
          </thead>
          <tbody>
            {r.rows.map((x) => (
              <tr key={x.assetId} className="border-b border-line">
                <td className="py-1 pr-3">{x.inventoryNo}</td>
                <td className="py-1 pr-3">
                  <Link href={`/assets/${x.assetId}/plan`} className="text-accent underline">
                    {x.name}
                  </Link>
                </td>
                <td className="py-1 pr-3">{x.groupName}</td>
                <td className="py-1 pr-3">
                  {x.assetAccount} / {x.depreciationAccount}
                </td>
                <td className="py-1 pr-3 text-right tabular-nums">{formatAmount(x.cost)}</td>
                <td className="py-1 pr-3 text-right tabular-nums">{formatAmount(x.accumulated)}</td>
                <td className="py-1 pr-3 text-right tabular-nums">{formatAmount(x.bookValue)}</td>
                <td className="py-1 text-right tabular-nums">
                  {x.unposted ? formatAmount(x.unposted) : ''}
                </td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr className="font-semibold">
              <td className="py-1 pr-3" colSpan={4}>
                Общо в {cur}
              </td>
              <td className="py-1 pr-3 text-right tabular-nums">{formatAmount(r.total.cost)}</td>
              <td className="py-1 pr-3 text-right tabular-nums">
                {formatAmount(r.total.accumulated)}
              </td>
              <td className="py-1 pr-3 text-right tabular-nums">
                {formatAmount(r.total.bookValue)}
              </td>
              <td />
            </tr>
          </tfoot>
        </table>
      )}
    </section>
  );
}
