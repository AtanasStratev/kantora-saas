import { formatAmount } from '@kantora/domain';
import { vatReconciliation } from '@kantora/db';
import Link from '@/components/Link';
import { EmptyState } from '@/components/ui';
import { getAppContext } from '@/lib/context';
import { appPool } from '@/lib/db';
import { periodLabel } from '@/lib/period';
import { allowed } from '@/lib/allowed';

const TITLE = { sales: 'Дневник за продажбите', purchases: 'Дневник за покупките' } as const;
const COMPARED = {
  sales: 'кол. 02-20 (начислен ДДС) срещу кредитния оборот на сметката (кредит − дебит)',
  purchases:
    'кол. 03-41 + 03-42 (данъчен кредит) срещу дебитния оборот на сметката (дебит − кредит)',
} as const;

/**
 * Равняване на дневниците по ДДС с оборотите на сметките за ДДС (ADR-0022): each
 * difference is explained by its document or entry; what is left must be zero.
 */
export default async function VatReconciliationPage() {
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
  const rep = await vatReconciliation(appPool, tenant, ctx.period.id);
  return (
    <div className="max-w-4xl">
      <p className="mb-2 text-sm">
        <Link className="text-accent underline" href="/vat">
          ← Документи по ДДС
        </Link>
      </p>
      <h1 className="mb-1 text-xl font-semibold">
        Равняване на дневниците със сметките за ДДС — {periodLabel(ctx.period)}
      </h1>
      <p className="mb-4 text-sm text-fg-muted">
        {ctx.company.name} · в {ctx.period.ledgerCurrency} · осчетоводените статии на месеца, без
        началните салда. Всяка разлика се обяснява с документ или статия.
      </p>
      {rep.problems.length > 0 ? (
        <section role="alert" className="mb-4 rounded border border-negative p-3 text-sm">
          <ul className="list-disc pl-5">
            {rep.problems.map((p) => (
              <li key={p}>{p}</li>
            ))}
          </ul>
          <p className="mt-2">
            <Link className="text-accent underline" href="/vat/settings">
              Настройки на ДДС
            </Link>
          </p>
        </section>
      ) : null}
      {rep.sides.map((s) => {
        const ok = s.unexplained === '0.00';
        return (
          <section key={s.book} aria-labelledby={`rec-${s.book}`} className="mb-8">
            <h2 id={`rec-${s.book}`} className="mb-1 text-base font-semibold">
              {TITLE[s.book]} и сметка {s.account ? `${s.account.code} ${s.account.name}` : '—'}
            </h2>
            <p className="mb-2 text-xs text-fg-muted">{COMPARED[s.book]}</p>
            <dl className="mb-3 grid max-w-md grid-cols-[1fr_auto] gap-x-4 gap-y-1 text-sm">
              <dt>ДДС в дневника</dt>
              <dd className="text-right tabular-nums" data-testid={`rec-${s.book}-ledger`}>
                {formatAmount(s.ledgerVat)}
              </dd>
              <dt>Оборот по сметката</dt>
              <dd className="text-right tabular-nums" data-testid={`rec-${s.book}-account`}>
                {formatAmount(s.accountTurnover)}
              </dd>
              <dt className="font-semibold">Разлика</dt>
              <dd
                className="text-right font-semibold tabular-nums"
                data-testid={`rec-${s.book}-diff`}
              >
                {formatAmount(s.difference)}
              </dd>
            </dl>
            {s.items.length > 0 ? (
              <table
                className="mb-3 w-full border-collapse text-sm"
                aria-label={`Обяснение на разликата: ${TITLE[s.book]}`}
              >
                <thead>
                  <tr className="border-b border-line-strong text-left text-xs text-fg-muted">
                    <th className="px-2 py-1 font-normal">Документ или статия</th>
                    <th className="px-2 py-1 font-normal">Причина</th>
                    <th className="px-2 py-1 text-right font-normal">Сума</th>
                  </tr>
                </thead>
                <tbody>
                  {s.items.map((i) => (
                    <tr key={`${i.ref}-${i.reason}`} className="border-b border-line">
                      <td className="px-2 py-1">{i.ref}</td>
                      <td className="px-2 py-1">{i.reason}</td>
                      <td className="px-2 py-1 text-right tabular-nums">
                        {formatAmount(i.amount)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : null}
            <p
              className={`text-sm font-semibold ${ok ? 'text-positive' : 'text-negative'}`}
              data-testid={`rec-${s.book}-status`}
            >
              {ok
                ? s.items.length === 0
                  ? 'Дневникът и сметката съвпадат.'
                  : 'Разликата е обяснена изцяло.'
                : `Необяснена разлика: ${formatAmount(s.unexplained)}`}
            </p>
          </section>
        );
      })}
    </div>
  );
}
