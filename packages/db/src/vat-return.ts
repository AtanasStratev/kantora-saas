import {
  counterpartyOptional,
  DEKLAR_LAYOUT,
  FieldError,
  joinRecords,
  PURCHASE_FIELDS,
  PURCHASE_LAYOUT,
  record,
  SALES_FIELDS,
  SALES_LAYOUT,
  vatReturn,
  type PurchaseField,
  type ReturnCell,
  type ReturnChoices,
  type SalesField,
} from '@kantora/domain';
import type { Pool } from 'pg';
import type { ReportTenant } from './reports';
import { withTenant } from './tenant';
import { vatLedger, type VatLedger } from './vat';

/**
 * The VAT return of a month and its three files (ADR-0020): the cells from the ledgers,
 * the records of DEKLAR.TXT, PRODAGBI.TXT and POKUPKI.TXT, and every problem found
 * before export, with the record it comes from. Nothing is exported while a problem
 * remains; names and descriptions longer than their field are shortened with a notice.
 */
export type VatReturnPackage = {
  month: string;
  company: { name: string; vatNumber: string | null };
  sales: VatLedger;
  purchases: VatLedger;
  cells: Record<ReturnCell, string>;
  problems: string[];
  notices: string[];
  /** The file contents (not yet encoded), present only when there is no problem. */
  files: { 'DEKLAR.TXT': string; 'PRODAGBI.TXT': string; 'POKUPKI.TXT': string } | null;
};

const cut = (s: string, len: number) => [...s].slice(0, len).join('');

export async function vatReturnPackage(
  pool: Pool,
  tenant: ReportTenant,
  periodId: string,
  choices: ReturnChoices,
  submitter: string,
): Promise<VatReturnPackage> {
  const [sales, purchases, company] = await Promise.all([
    vatLedger(pool, tenant, periodId, 'sales'),
    vatLedger(pool, tenant, periodId, 'purchases'),
    withTenant(
      pool,
      tenant,
      async (c) =>
        (
          await c.query<{ name: string; vat_number: string | null }>(
            'SELECT name, vat_number FROM app.company WHERE id = $1',
            [tenant.companyId],
          )
        ).rows[0],
    ),
  ]);
  const totals = <K extends string>(fields: readonly { code: K }[], t: Record<string, string>) =>
    Object.fromEntries(fields.map((f) => [f.code, t[f.code] ?? '0.00'])) as Record<K, string>;
  const ret = vatReturn(
    totals<SalesField>(SALES_FIELDS, sales.totals),
    totals<PurchaseField>(PURCHASE_FIELDS, purchases.totals),
    choices,
  );
  const problems = [...ret.problems];
  const notices: string[] = [];
  const vatNumber = company?.vat_number ?? null;
  if (!vatNumber) problems.push('Фирмата няма ДДС номер (Настройки на ДДС).');
  if (!submitter.trim()) problems.push('Въведете лицето, подаващо данните (кл. 00-04).');
  const period = sales.month.slice(0, 4) + sales.month.slice(5, 7);

  const records = (led: VatLedger, layout: typeof SALES_LAYOUT, p: '02' | '03') =>
    led.records.flatMap((r) => {
      const where = `${led.book === 'sales' ? 'Дневник за продажбите' : 'Дневник за покупките'}, № ${r.seq} (${r.number})`;
      if (!r.counterpartyId && !counterpartyOptional(r.kindCode)) {
        problems.push(`${where}: контрагентът няма ДДС номер или ЕИК.`);
      }
      // A late protocol belongs to the month the tax became chargeable (ППЗДДС чл. 81, ал. 5),
      // but NRA's program refuses a document dated after the period (manual v15.01).
      if (r.issueDate.slice(0, 7) > led.month.slice(0, 7)) {
        notices.push(
          `${where}: протоколът е издаден след срока и е с дата след месеца. Ако декларацията за месеца вече е подадена, уточнете с НАП как се поправя (ЗДДС, чл. 126).`,
        );
      }
      if ([...r.counterpartyName].length > 50)
        notices.push(`${where}: името на контрагента е съкратено до 50 знака.`);
      if ([...r.goods].length > 30)
        notices.push(`${where}: видът на стоката е съкратен до 30 знака.`);
      const head =
        p === '02'
          ? {
              '02-00': vatNumber ?? '',
              '02-01': period,
              '02-03': String(r.seq),
              '02-04': r.kindCode,
              '02-05': r.number,
              '02-06': r.issueDate,
              '02-07': r.counterpartyId,
              '02-08': cut(r.counterpartyName, 50),
              '02-09': cut(r.goods, 30),
              '02-27': r.supplyCode,
            }
          : {
              '03-02': vatNumber ?? '',
              '03-01': period,
              '03-04': String(r.seq),
              '03-05': r.kindCode,
              '03-06': r.number,
              '03-07': r.issueDate,
              '03-08': r.counterpartyId,
              '03-09': cut(r.counterpartyName, 50),
              '03-10': cut(r.goods, 30),
              '03-45': r.supplyCode,
            };
      try {
        return [record(layout, { ...head, ...r.fields })];
      } catch (e) {
        if (!(e instanceof FieldError)) throw e;
        problems.push(`${where}: ${e.message}`);
        return [];
      }
    });

  const sRecords = records(sales, SALES_LAYOUT, '02');
  const pRecords = records(purchases, PURCHASE_LAYOUT, '03');
  let deklar = '';
  try {
    deklar = record(DEKLAR_LAYOUT, {
      '00-01': vatNumber ?? '',
      '00-02': cut(company?.name ?? '', 50),
      '00-03': period,
      '00-04': submitter.trim(),
      '00-05': String(sales.records.length),
      '00-06': String(purchases.records.length),
      ...ret.cells,
    });
  } catch (e) {
    if (!(e instanceof FieldError)) throw e;
    problems.push(`DEKLAR.TXT: ${e.message}`);
  }
  if ([...(company?.name ?? '')].length > 50)
    notices.push('Името на фирмата е съкратено до 50 знака.');

  return {
    month: sales.month,
    company: { name: company?.name ?? '', vatNumber },
    sales,
    purchases,
    cells: ret.cells,
    problems,
    notices,
    files:
      problems.length === 0
        ? {
            'DEKLAR.TXT': deklar,
            'PRODAGBI.TXT': joinRecords(sRecords),
            'POKUPKI.TXT': joinRecords(pRecords),
          }
        : null,
  };
}
