import { formatAmount, formatDate, pageOf } from '@kantora/domain';
import Link from '@/components/Link';
import { Pager } from '@/components/Pager';
import { EmptyState } from '@/components/ui';
import { ExportLinks } from '@/components/ExportLinks';
import { getAppContext } from '@/lib/context';
import { periodLabel } from '@/lib/period';
import { LEDGER_TITLE, vatLedger, visibleFields } from '@/lib/vat-ledger';
import { allowed } from '@/lib/allowed';

/**
 * Дневник за покупките и дневник за продажбите за месеца (ППЗДДС приложение № 12, ADR-0019).
 * The documents whose ledger month it is; numbered 1, 2, 3 … as the file will be.
 */
export default async function VatLedgerPage({
  searchParams,
}: {
  searchParams: Promise<{ book?: string; page?: string }>;
}) {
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
  const book = (await searchParams).book === 'purchases' ? 'purchases' : 'sales';
  const tenant = { userId: ctx.user.id, officeId: ctx.office.id, companyId: ctx.company.id };
  const led = await vatLedger(tenant, ctx.period.id, book);
  const fields = visibleFields(led);
  const shown = pageOf(led.records, (await searchParams).page);

  return (
    <div>
      <p className="mb-2 text-sm">
        <Link className="text-accent underline" href="/vat">
          ← Документи по ДДС
        </Link>
      </p>
      <h1 className="mb-1 text-xl font-semibold">
        {LEDGER_TITLE[book]} — {periodLabel(ctx.period)}
      </h1>
      <p className="mb-3 text-sm text-fg-muted">
        {ctx.company.name} · в {ctx.period.ledgerCurrency} (ЗВЕРБ, чл. 50) · колоните са по ППЗДДС,
        приложение № 12. На екрана са колоните със суми; в Excel и PDF са всички.
      </p>
      <nav aria-label="Дневник" className="mb-4 flex flex-wrap items-center gap-2 text-sm">
        {(['sales', 'purchases'] as const).map((b) => (
          <Link
            key={b}
            href={`/vat/ledger?book=${b}`}
            aria-current={b === book ? 'page' : undefined}
            className={`rounded border px-2 py-0.5 ${b === book ? 'border-accent font-semibold' : 'border-line'}`}
          >
            {LEDGER_TITLE[b]}
          </Link>
        ))}
        {led.records.length > 0 ? (
          <span className="ml-auto">
            <ExportLinks report="vat-ledger" params={{ book }} />
          </span>
        ) : null}
      </nav>
      {led.records.length === 0 ? (
        <EmptyState
          title="Няма документи в дневника за месеца"
          next="Документите се въвеждат от „Документи по ДДС“ → „Нов документ“."
        />
      ) : (
        <>
          <Pager of={shown} what="документа" keep={{ book }} />
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-sm" aria-label={LEDGER_TITLE[book]}>
              <thead>
                <tr className="border-b border-line-strong text-left text-xs text-fg-muted align-bottom">
                  <th className="px-2 py-1 text-right font-normal">№</th>
                  <th className="px-2 py-1 font-normal">Вид</th>
                  <th className="px-2 py-1 font-normal">Документ</th>
                  <th className="px-2 py-1 font-normal">Дата</th>
                  <th className="px-2 py-1 font-normal">Контрагент</th>
                  <th className="px-2 py-1 font-normal">Стока/услуга</th>
                  {fields.map((f) => (
                    <th
                      key={f.code}
                      className="max-w-36 px-2 py-1 text-right font-normal"
                      title={f.label}
                    >
                      <span className="block tabular-nums">{f.code}</span>
                      <span className="block">{f.label}</span>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {shown.rows.map((r) => (
                  <tr key={`${r.documentId}|${r.isAnnulment}`} className="border-b border-line">
                    <td className="px-2 py-1 text-right tabular-nums">{r.seq}</td>
                    <td className="px-2 py-1 tabular-nums">{r.kindCode}</td>
                    <td className="px-2 py-1">
                      {r.number}
                      {r.isAnnulment ? (
                        <span className="block text-xs text-fg-muted">анулиране</span>
                      ) : null}
                    </td>
                    <td className="px-2 py-1 tabular-nums">{formatDate(r.issueDate)}</td>
                    <td className="px-2 py-1">
                      {r.counterpartyName}
                      {r.counterpartyId ? (
                        <span className="block text-xs text-fg-muted tabular-nums">
                          {r.counterpartyId}
                        </span>
                      ) : null}
                    </td>
                    <td className="px-2 py-1">
                      {r.goods}
                      {r.supplyCode ? (
                        <span className="block text-xs text-fg-muted">
                          колона 8а: {r.supplyCode}
                        </span>
                      ) : null}
                    </td>
                    {fields.map((f) => (
                      <td key={f.code} className="px-2 py-1 text-right tabular-nums">
                        {formatAmount(r.fields[f.code] ?? '0')}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr className="border-t-2 border-line-strong font-semibold">
                  <td colSpan={6} className="px-2 py-1">
                    Общо ({led.records.length} {led.records.length === 1 ? 'документ' : 'документа'}
                    )
                  </td>
                  {fields.map((f) => (
                    <td
                      key={f.code}
                      className="px-2 py-1 text-right tabular-nums"
                      data-testid={`led-${f.code}`}
                    >
                      {formatAmount(led.totals[f.code] ?? '0')}
                    </td>
                  ))}
                </tr>
              </tfoot>
            </table>
          </div>
          <Pager below of={shown} what="документа" keep={{ book }} />
        </>
      )}
    </div>
  );
}
