import { VIES_COUNTRIES } from '@kantora/domain';
import { changeableProtocols, withTenant } from '@kantora/db';
import Link from '@/components/Link';
import { EmptyState } from '@/components/ui';
import { getAppContext } from '@/lib/context';
import { appPool } from '@/lib/db';
import { loadAccounts, loadCounterparties } from '@/lib/ledger-data';
import { ProtocolForm } from './ProtocolForm';
import { allowed } from '@/lib/allowed';

/** Нов протокол по чл. 117 ЗДДС (ADR-0064). */
export default async function NewProtocolPage() {
  const ctx = await getAppContext();
  const role = ctx.office?.role;
  if (!ctx.office || !ctx.company || !ctx.period) {
    return (
      <EmptyState title="Изберете фирма и период" next="Смяна на фирма:" shortcut="Ctrl+Shift+K" />
    );
  }
  if (!allowed(role, 'accounting.post')) {
    return (
      <EmptyState
        title="Нямате право да осчетоводявате"
        next="Обърнете се към собственика на кантората."
      />
    );
  }
  const tenant = { userId: ctx.user.id, officeId: ctx.office.id, companyId: ctx.company.id };
  const [accounts, counterparties, { params, originals }] = await Promise.all([
    loadAccounts(tenant),
    loadCounterparties(tenant),
    withTenant(appPool, tenant, async (c) => ({
      // The rates and the terms of чл. 63 and чл. 117, each with its validity.
      params: (
        await c.query<{
          key: string;
          value: string;
          from: string;
          to: string | null;
          source: string;
        }>(
          `SELECT key, trim_scale(value_numeric)::text AS value, to_char(valid_from, 'YYYY-MM-DD') AS from,
                  to_char(valid_to, 'YYYY-MM-DD') AS to, source_ref AS source
           FROM app.legal_parameter
           WHERE value_numeric IS NOT NULL
             AND (key LIKE 'vat\\_rate\\_%'
                  OR key IN ('vat_protocol_issue_days', 'vat_acquisition_chargeable_day'))
           ORDER BY value_numeric DESC`,
        )
      ).rows,
      originals: await changeableProtocols(c),
    })),
  ]);
  const todayIso = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Sofia' }).format(
    new Date(),
  );
  const p = ctx.period;
  const first = `${p.year}-${String(p.month).padStart(2, '0')}-01`;
  const last = new Date(Date.UTC(p.year, p.month, 0)).toISOString().slice(0, 10);

  return (
    <div className="max-w-6xl">
      <p className="mb-2 text-sm">
        <Link className="text-accent underline" href="/vat">
          ← Документи по ДДС
        </Link>
      </p>
      <h1 className="mb-1 text-xl font-semibold">Нов протокол по чл. 117 — {ctx.company.name}</h1>
      <p className="mb-4 max-w-3xl text-sm text-fg-muted">
        С протокола фирмата сама си начислява ДДС като получател. Той влиза и в двата дневника.
        Фактурата на доставчика не се въвежда отделно: посочва се тук. Сумите са в{' '}
        {p.ledgerCurrency}.
      </p>
      <ProtocolForm
        accounts={accounts
          .filter((a) => a.isPostable && a.isActive)
          .map((a) => ({ id: a.id, label: `${a.code} ${a.name}`, unit: a.quantityUnit }))}
        suppliers={counterparties
          .filter((c) => c.isActive)
          .map((c) => {
            const prefix = c.vatNumber?.slice(0, 2) ?? '';
            return {
              id: c.id,
              label: c.vatNumber ? `${c.name} (${c.vatNumber})` : c.name,
              isEu: prefix !== 'BG' && (VIES_COUNTRIES as readonly string[]).includes(prefix),
              isBg: c.country.trim() === 'BG',
            };
          })}
        params={params}
        originals={originals}
        period={{ year: p.year, month: p.month, today: todayIso }}
        defaultDate={todayIso >= first && todayIso <= last ? todayIso : last}
      />
    </div>
  );
}
