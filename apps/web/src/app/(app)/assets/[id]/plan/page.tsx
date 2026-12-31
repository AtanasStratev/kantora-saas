import {
  ASSET_CHANGE_LABEL,
  can,
  formatAmount,
  formatDate,
  formatUsefulLife,
  TAX_BASIS_LABEL,
  TAX_START_LABEL,
  taxCategoryRoman,
  type PlanMonth,
} from '@kantora/domain';
import { assetPlans, type FixedAssetChange } from '@kantora/db';
import Decimal from 'decimal.js';
import Link from '@/components/Link';
import { notFound } from 'next/navigation';
import { z } from 'zod';
import { EmptyState } from '@/components/ui';
import { getAppContext } from '@/lib/context';
import { appPool } from '@/lib/db';
import { ChangeForm, RemoveChange } from './ChangeForm';
import { allowed } from '@/lib/allowed';

const th = 'px-2 py-1 font-normal';
const num = 'px-2 py-1 text-right tabular-nums';

/** The accounting plan by year: months, amount, and the values at the year's end. */
function byYear(months: PlanMonth[]) {
  const years = new Map<
    string,
    { year: number; currency: string; n: number; sum: Decimal; last: PlanMonth }
  >();
  for (const m of months) {
    const k = `${m.year}-${m.currency}`;
    const y = years.get(k) ?? {
      year: m.year,
      currency: m.currency,
      n: 0,
      sum: new Decimal(0),
      last: m,
    };
    y.n += 1;
    y.sum = y.sum.plus(m.amount);
    y.last = m;
    years.set(k, y);
  }
  return [...years.values()];
}

/** What a change did, in a few words. */
function changeDetail(c: FixedAssetChange): string {
  const parts: string[] = [];
  if (c.amount) parts.push(`${formatAmount(c.amount)} ${c.currency ?? ''}`.trim());
  if (c.usefulLifeMonths) parts.push(`полезен живот ${formatUsefulLife(c.usefulLifeMonths)}`);
  if (c.residualValue) {
    parts.push(`остатъчна стойност ${formatAmount(c.residualValue)} ${c.currency ?? ''}`.trim());
  }
  if (c.taxRate) parts.push(`норма ${c.taxRate.replace('.', ',')} %`);
  return parts.join('; ');
}

/** Both depreciation plans of an asset side by side (ADR-0032), with its changes (ADR-0034). */
export default async function AssetPlanPage({ params }: { params: Promise<{ id: string }> }) {
  const ctx = await getAppContext();
  const role = ctx.office?.role;
  if (!ctx.office || !ctx.company) {
    return <EmptyState title="Изберете фирма" next="Смяна на фирма:" shortcut="Ctrl+Shift+K" />;
  }
  if (!allowed(role, 'accounting.view')) {
    return (
      <EmptyState
        title="Нямате достъп до счетоводството"
        next="Обърнете се към собственика на кантората."
      />
    );
  }
  const { id } = await params;
  if (!z.uuid().safeParse(id).success) notFound();
  const tenant = { userId: ctx.user.id, officeId: ctx.office.id, companyId: ctx.company.id };
  const p = await assetPlans(appPool, tenant, id);
  if (!p) notFound();
  const a = p.asset;
  const acc = p.accounting;
  const years = byYear(acc.months);
  const canPost = can(role, 'accounting.post');

  return (
    <div>
      <p className="mb-2 text-sm">
        <Link className="text-accent underline" href="/assets">
          ← Регистър на активите
        </Link>
        {canPost ? (
          <>
            {' · '}
            <Link className="text-accent underline" href={`/assets/${a.id}`}>
              Поправка на актива
            </Link>
            {' · '}
            <Link className="text-accent underline" href={`/assets/${a.id}/disposal`}>
              Отписване
            </Link>
          </>
        ) : null}
      </p>
      <h1 className="mb-1 text-xl font-semibold">
        Амортизационни планове: № {a.inventoryNo} „{a.name}“
      </h1>
      <p className="mb-4 text-sm text-fg-muted">
        {a.groupName} · отчетна стойност {formatAmount(a.cost)} {a.currency}
        {a.putInUseDate ? ` · в употреба от ${formatDate(a.putInUseDate)}` : ' · не е в употреба'}
      </p>
      {a.opening ? (
        <p className="mb-4 rounded border border-line p-3 text-sm" role="note">
          Поет от досегашната програма: към {formatDate(a.opening.date)} натрупана амортизация{' '}
          {formatAmount(a.opening.accumulated)} {a.opening.currency}
          {a.opening.taxAccumulated !== null
            ? `, данъчна ${formatAmount(a.opening.taxAccumulated)} ${a.opening.currency}`
            : ''}
          . Плановете продължават от следващия месец.
        </p>
      ) : null}
      {a.disposedOn ? (
        <p className="mb-4 rounded border border-line p-3 text-sm" role="note">
          Отписан на {formatDate(a.disposedOn)}: плановете свършват с отписването.{' '}
          <Link className="text-accent underline" href={`/assets/${a.id}/disposal`}>
            Отписване
          </Link>
        </p>
      ) : null}
      {acc.conversion ? (
        <p className="mb-4 rounded border border-line p-3 text-sm" role="note">
          Превалутиране към 01.01.2026 (ЗВЕРБ, чл. 48, ал. 2, всяка стойност поотделно): отчетна
          стойност {formatAmount(acc.conversion.cost)} EUR, натрупана амортизация{' '}
          {formatAmount(acc.conversion.accumulated)} EUR
          {acc.conversion.residualValue !== '0.00'
            ? `, остатъчна стойност ${formatAmount(acc.conversion.residualValue)} EUR`
            : ''}
          . Начинът е за потвърждение от счетоводител.
        </p>
      ) : null}
      <div className="grid gap-6 xl:grid-cols-2">
        <section aria-labelledby="acc-plan">
          <h2 id="acc-plan" className="mb-1 font-semibold">
            Счетоводен план (СС 4, линеен метод)
          </h2>
          <p className="mb-2 text-xs text-fg-muted">
            Полезен живот {formatUsefulLife(a.usefulLifeMonths)}; остатъчна стойност{' '}
            {formatAmount(a.residualValue)}; от месеца след въвеждането в употреба.
          </p>
          {years.length === 0 ? (
            <EmptyState title="Няма план" next="Активът още не е въведен в употреба." />
          ) : (
            <>
              <table
                className="w-full border-collapse text-sm"
                aria-label="Счетоводен план по години"
              >
                <thead>
                  <tr className="border-b border-line-strong text-left text-xs text-fg-muted">
                    <th className={th}>Година</th>
                    <th className={th}>Месеци</th>
                    <th className={`${th} text-right`}>Амортизация</th>
                    <th className={`${th} text-right`}>Натрупана</th>
                    <th className={`${th} text-right`}>Балансова стойност</th>
                  </tr>
                </thead>
                <tbody>
                  {years.map((y) => (
                    <tr key={`${y.year}-${y.currency}`} className="border-b border-line">
                      <td className="px-2 py-1 tabular-nums">{y.year}</td>
                      <td className="px-2 py-1 tabular-nums">{y.n}</td>
                      <td className={num}>
                        {formatAmount(y.sum.toFixed(2))} {y.currency}
                      </td>
                      <td className={num}>{formatAmount(y.last.accumulated)}</td>
                      <td className={num}>{formatAmount(y.last.bookValue)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <details className="mt-2 text-sm">
                <summary className="cursor-pointer text-accent underline">
                  По месеци ({acc.months.length})
                </summary>
                <table
                  className="mt-2 w-full border-collapse"
                  aria-label="Счетоводен план по месеци"
                >
                  <thead>
                    <tr className="border-b border-line-strong text-left text-xs text-fg-muted">
                      <th className={th}>Месец</th>
                      <th className={`${th} text-right`}>Амортизация</th>
                      <th className={`${th} text-right`}>Натрупана</th>
                      <th className={`${th} text-right`}>Балансова стойност</th>
                    </tr>
                  </thead>
                  <tbody>
                    {acc.months.map((m) => (
                      <tr key={`${m.year}-${m.month}`} className="border-b border-line">
                        <td className="px-2 py-1 tabular-nums">
                          {String(m.month).padStart(2, '0')}.{m.year}
                        </td>
                        <td className={num}>
                          {formatAmount(m.amount)} {m.currency}
                        </td>
                        <td className={num}>{formatAmount(m.accumulated)}</td>
                        <td className={num}>{formatAmount(m.bookValue)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </details>
            </>
          )}
        </section>
        <section aria-labelledby="tax-plan">
          <h2 id="tax-plan" className="mb-1 font-semibold">
            Данъчен план (ЗКПО, чл. 58)
          </h2>
          {!p.tax.ok ? (
            <EmptyState title="Няма данъчен план" next={p.tax.reason} />
          ) : (
            <>
              <p className="mb-2 text-xs text-fg-muted">
                Категория {a.taxCategory ? taxCategoryRoman(a.taxCategory) : ''}; норма{' '}
                {p.tax.ratePercent.replace('.', ',')} %{p.tax.isMax ? ' (максималната)' : ''},{' '}
                {TAX_BASIS_LABEL[a.taxBasis]}; {TAX_START_LABEL[p.tax.start]}.
              </p>
              {p.tax.plan.conversion ? (
                <p className="mb-2 text-xs text-fg-muted">
                  Към 01.01.2026: данъчна амортизируема стойност{' '}
                  {formatAmount(p.tax.plan.conversion.das)} EUR, начислена{' '}
                  {formatAmount(p.tax.plan.conversion.accumulated)} EUR.
                </p>
              ) : null}
              {p.tax.plan.years.length === 0 ? (
                <EmptyState title="Няма план" next="Активът още не е въведен в употреба." />
              ) : (
                <table
                  className="w-full border-collapse text-sm"
                  aria-label="Данъчен план по години"
                >
                  <thead>
                    <tr className="border-b border-line-strong text-left text-xs text-fg-muted">
                      <th className={th}>Година</th>
                      <th className={th}>Месеци</th>
                      <th className={`${th} text-right`}>Норма, %</th>
                      <th className={`${th} text-right`}>Годишна амортизация</th>
                      <th className={`${th} text-right`}>Начислена</th>
                      <th className={`${th} text-right`}>Данъчна стойност</th>
                    </tr>
                  </thead>
                  <tbody>
                    {p.tax.plan.years.map((y) => (
                      <tr key={y.year} className="border-b border-line">
                        <td className="px-2 py-1 tabular-nums">{y.year}</td>
                        <td className="px-2 py-1 tabular-nums">{y.months}</td>
                        <td className={num}>{y.ratePercent.replace('.', ',')}</td>
                        <td className={num}>
                          {formatAmount(y.amount)} {y.currency}
                          {y.reversal ? (
                            <span className="block text-xs text-warning">
                              вкл. {formatAmount(y.reversal)} по чл. 59, ал. 2
                            </span>
                          ) : null}
                        </td>
                        <td className={num}>{formatAmount(y.accumulated)}</td>
                        <td className={num}>{formatAmount(y.taxValue)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </>
          )}
        </section>
      </div>

      <section aria-labelledby="changes" className="mt-8 max-w-4xl">
        <h2 id="changes" className="mb-1 font-semibold">
          Промени
        </h2>
        <p className="mb-2 text-xs text-fg-muted">
          Счетоводно промяната действа от месеца след датата си и не засяга начислените месеци (СС
          4, т. 7.2). Данъчно: подобрението увеличава стойността от месеца на завършването (ЗКПО,
          чл. 63); спиране за повече от 12 месеца сторнира тези 12 месеца (чл. 59).
        </p>
        {p.changes.length === 0 ? (
          <p className="mb-3 text-sm text-fg-muted">Няма промени.</p>
        ) : (
          <table className="mb-4 w-full border-collapse text-sm" aria-label="Промени по актива">
            <thead>
              <tr className="border-b border-line-strong text-left text-xs text-fg-muted">
                <th className={th}>Дата</th>
                <th className={th}>Вид</th>
                <th className={th}>Подробности</th>
                <th className={th}>Документ</th>
                {canPost ? (
                  <th className={th}>
                    <span className="sr-only">Действие</span>
                  </th>
                ) : null}
              </tr>
            </thead>
            <tbody>
              {p.changes.map((c) => (
                <tr key={c.id} className="border-b border-line">
                  <td className="px-2 py-1 tabular-nums">
                    {c.kind === 'tax_rate' ? c.date.slice(0, 4) : formatDate(c.date)}
                  </td>
                  <td className="px-2 py-1">{ASSET_CHANGE_LABEL[c.kind]}</td>
                  <td className="px-2 py-1">{changeDetail(c)}</td>
                  <td className="px-2 py-1">{c.document ?? ''}</td>
                  {canPost ? (
                    <td className="px-2 py-1">
                      {a.disposedOn ? (
                        <span className="text-xs text-fg-muted">активът е отписан</span>
                      ) : c.removable ? (
                        <RemoveChange
                          id={c.id}
                          label={`промяната от ${c.kind === 'tax_rate' ? c.date.slice(0, 4) : formatDate(c.date)}`}
                        />
                      ) : (
                        <span className="text-xs text-fg-muted">има начисления след нея</span>
                      )}
                    </td>
                  ) : null}
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {canPost && a.putInUseDate && !a.disposedOn ? (
          <ChangeForm assetId={a.id} hasTax={a.taxCategory !== null} />
        ) : null}
      </section>
    </div>
  );
}
