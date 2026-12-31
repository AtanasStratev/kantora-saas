import { formatAmount, taxCategoryRoman, type TaxCategory } from '@kantora/domain';
import { assetTaxYear } from '@kantora/db';
import Link from '@/components/Link';
import { ExportLinks } from '@/components/ExportLinks';
import { EmptyState } from '@/components/ui';
import { getAppContext } from '@/lib/context';
import { appPool } from '@/lib/db';
import { allowed } from '@/lib/allowed';

/**
 * Счетоводни и данъчни амортизации за годината на избрания период (ЗКПО, чл. 54 и 66):
 * подготовка за ГДД (Фаза 6), ADR-0037.
 */
export default async function AssetTaxYearPage() {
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
  const r = await assetTaxYear(appPool, tenant, ctx.period.id);
  if (!r)
    return (
      <EmptyState title="Периодът не е намерен" next="Изберете друг период:" shortcut="Alt+P" />
    );
  const fmt = (v: string | null) => (v === null ? '' : formatAmount(v));
  const gaps = r.rows.filter((x) => x.planDifference !== null);

  return (
    <section>
      <p className="mb-2 text-sm">
        <Link href="/assets" className="text-accent underline">
          ← Регистър на активите
        </Link>
      </p>
      <div className="mb-1 flex flex-wrap items-center gap-3">
        <h1 className="text-xl font-semibold">Амортизации за {r.year} г.: счетоводни и данъчни</h1>
        <span className="ml-auto">
          {r.rows.length > 0 ? <ExportLinks report="asset-tax-year" params={{}} /> : null}
        </span>
      </div>
      <p className="mb-4 max-w-3xl text-sm text-fg-muted">
        В {r.currency}. Счетоводната амортизация е начислената в книгите за годината и увеличава
        финансовия резултат (ЗКПО, чл. 54, ал. 2); данъчната е по данъчния план и го намалява (ал.
        1). При отписване: балансовата стойност увеличава, данъчната стойност намалява (чл. 66).
        Активите без данъчна амортизация не са тук. Друга година: <kbd>Alt</kbd>+<kbd>P</kbd>.
      </p>
      {gaps.length > 0 ? (
        <p role="status" className="mb-3 rounded border border-line px-3 py-2 text-sm">
          Начислената амортизация се различава от плана за годината при {gaps.length}{' '}
          {gaps.length === 1 ? 'актив' : 'актива'} (колона „Разлика с плана“): начислете
          пропуснатите месеци или, ако активът е внесен в средата на годината, добавете
          амортизацията от досегашната програма.
        </p>
      ) : null}
      {r.skipped.length > 0 ? (
        <p className="mb-3 text-sm text-negative">
          Без данъчен план:{' '}
          {r.skipped.map((s) => `№ ${s.inventoryNo} ${s.name} (${s.reason})`).join('; ')}.
        </p>
      ) : null}
      {r.rows.length === 0 ? (
        <EmptyState title="Няма данъчни амортизируеми активи за годината" next="Регистър:" />
      ) : (
        <table className="w-full text-sm" aria-label="Амортизации за годината">
          <thead>
            <tr className="text-left text-fg-muted">
              <th className="font-normal" colSpan={4} />
              <th className="border-b border-line text-center font-normal" colSpan={2}>
                Амортизация
              </th>
              <th className="border-b border-line text-center font-normal" colSpan={2}>
                Отписване (чл. 66)
              </th>
              <th className="font-normal" colSpan={2} />
            </tr>
            <tr className="border-b border-line text-left text-fg-muted">
              <th className="py-1 pr-3 font-normal">Инв. №</th>
              <th className="py-1 pr-3 font-normal">Наименование</th>
              <th className="py-1 pr-3 font-normal">Кат.</th>
              <th className="py-1 pr-3 text-right font-normal">Норма, %</th>
              <th className="py-1 pr-3 text-right font-normal">Счетоводна (+)</th>
              <th className="py-1 pr-3 text-right font-normal">Данъчна (−)</th>
              <th className="py-1 pr-3 text-right font-normal">Балансова (+)</th>
              <th className="py-1 pr-3 text-right font-normal">Данъчна (−)</th>
              <th className="py-1 pr-3 text-right font-normal">Данъчна стойност</th>
              <th className="py-1 text-right font-normal">Разлика с плана</th>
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
                  {x.shortageException ? (
                    <span className="ml-1 text-fg-muted">(липса: чл. 66, ал. 3)</span>
                  ) : null}
                </td>
                <td className="py-1 pr-3">{taxCategoryRoman(x.taxCategory as TaxCategory)}</td>
                <td className="py-1 pr-3 text-right tabular-nums">
                  {x.ratePercent.replace('.', ',')}
                </td>
                <td className="py-1 pr-3 text-right tabular-nums">{fmt(x.accounting)}</td>
                <td className="py-1 pr-3 text-right tabular-nums">{fmt(x.tax)}</td>
                <td className="py-1 pr-3 text-right tabular-nums">{fmt(x.disposalIncrease)}</td>
                <td className="py-1 pr-3 text-right tabular-nums">{fmt(x.disposalDecrease)}</td>
                <td className="py-1 pr-3 text-right tabular-nums">{fmt(x.taxValue)}</td>
                <td className="py-1 text-right tabular-nums">{fmt(x.planDifference)}</td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr className="font-semibold">
              <td className="py-1 pr-3" colSpan={4}>
                Общо
              </td>
              <td className="py-1 pr-3 text-right tabular-nums">{fmt(r.total.accounting)}</td>
              <td className="py-1 pr-3 text-right tabular-nums">{fmt(r.total.tax)}</td>
              <td className="py-1 pr-3 text-right tabular-nums">{fmt(r.total.disposalIncrease)}</td>
              <td className="py-1 pr-3 text-right tabular-nums">{fmt(r.total.disposalDecrease)}</td>
              <td colSpan={2} />
            </tr>
          </tfoot>
        </table>
      )}
    </section>
  );
}
