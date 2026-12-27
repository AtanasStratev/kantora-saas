import 'server-only';
import { PURCHASE_FIELDS, SALES_FIELDS } from '@kantora/domain';
import { vatLedger as query, type VatLedger } from '@kantora/db';
import Decimal from 'decimal.js';
import { appPool } from './db';
import type { ReportTable } from './export/table';

export type { VatLedger } from '@kantora/db';

type Tenant = { userId: string; officeId: string; companyId: string };
export const vatLedger = (t: Tenant, periodId: string, book: 'sales' | 'purchases') =>
  query(appPool, t, periodId, book);

export const LEDGER_TITLE = { sales: 'Дневник за продажбите', purchases: 'Дневник за покупките' };
export const fieldsOf = (book: 'sales' | 'purchases') =>
  book === 'sales' ? SALES_FIELDS : PURCHASE_FIELDS;

/**
 * Columns shown on screen: the totals the return takes (02-10/02-20, or 03-31/03-41) and
 * every other column with an amount in some record this month (they may add up to zero). The export has all of them.
 */
export function visibleFields(led: VatLedger): { code: string; label: string }[] {
  const always = led.book === 'sales' ? ['02-10', '02-20'] : ['03-31', '03-41'];
  return fieldsOf(led.book).filter(
    (f) =>
      always.includes(f.code) ||
      led.records.some((r) => !new Decimal(r.fields[f.code] ?? '0').isZero()),
  );
}

const isoToBg = (iso: string) => `${iso.slice(8, 10)}.${iso.slice(5, 7)}.${iso.slice(0, 4)}`;

/** The ledger as a report table: every column of ППЗДДС приложение № 12, in its order. */
export function vatLedgerTable(
  led: VatLedger,
  meta: { company: string; label: string; currency: string },
): ReportTable {
  const fields = fieldsOf(led.book);
  return {
    fileName: `${led.book === 'sales' ? 'dnevnik-prodazhbi' : 'dnevnik-pokupki'}-${led.month.slice(0, 7)}`,
    sheetName: LEDGER_TITLE[led.book],
    title: `${LEDGER_TITLE[led.book]} — ${meta.company}`,
    subtitle: `${meta.label} · в ${meta.currency} · колоните са по ППЗДДС, приложение № 12`,
    columns: [
      { header: '№', kind: 'text', width: 6 },
      { header: 'Вид', kind: 'text', width: 5 },
      { header: 'Документ №', kind: 'text', width: 14 },
      { header: 'Дата', kind: 'text', width: 11 },
      { header: 'ИН на контрагента', kind: 'text', width: 16 },
      { header: 'Контрагент', kind: 'text', width: 26 },
      { header: 'Вид на стоката/услугата', kind: 'text', width: 24 },
      { header: 'Колона 8а', kind: 'text', width: 9 },
      ...fields.map((f) => ({
        header: `${f.code} ${f.label}`,
        kind: 'amount' as const,
        width: 16,
      })),
    ],
    rows: led.records.map((r) => [
      String(r.seq),
      r.kindCode,
      r.number,
      isoToBg(r.issueDate),
      r.counterpartyId,
      r.counterpartyName,
      r.goods,
      r.supplyCode,
      ...fields.map((f) => r.fields[f.code] ?? '0.00'),
    ]),
    total: ['Общо', '', '', '', '', '', '', '', ...fields.map((f) => led.totals[f.code] ?? '0.00')],
  };
}
