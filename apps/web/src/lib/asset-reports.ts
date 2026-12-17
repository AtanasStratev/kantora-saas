import type { AssetRegisterReport, AssetTaxYearReport } from '@kantora/db';
import { formatDate, taxCategoryRoman, type TaxCategory } from '@kantora/domain';
import type { ReportTable } from './export/table';

/** The register at a month end and its reconciliation with the ledger (ADR-0037). */
export function assetRegisterTable(r: AssetRegisterReport, company: string): ReportTable {
  const diff = r.reconciliation.filter((x) => x.difference !== '0.00');
  return {
    fileName: `registar-dma-${r.period.endDate}`,
    sheetName: 'Регистър на ДМА',
    title: `Регистър на ДМА — ${company}`,
    subtitle: `към ${formatDate(r.period.endDate)} · в ${r.period.currency} · амортизация: начислената в книгите`,
    columns: [
      { header: 'Инв. №', kind: 'text', width: 8 },
      { header: 'Наименование', kind: 'text', width: 30 },
      { header: 'Група', kind: 'text', width: 16 },
      { header: 'В употреба от', kind: 'text', width: 12 },
      { header: 'Сметки', kind: 'text', width: 12 },
      { header: 'Отчетна стойност', kind: 'amount', width: 15 },
      { header: 'Амортизация', kind: 'amount', width: 15 },
      { header: 'Балансова стойност', kind: 'amount', width: 15 },
      { header: 'Неначислено по плана', kind: 'amount', width: 15 },
    ],
    rows: r.rows.map((x) => [
      x.inventoryNo,
      x.name,
      x.groupName,
      x.putInUseDate ? formatDate(x.putInUseDate) : '',
      `${x.assetAccount} / ${x.depreciationAccount}`,
      x.cost,
      x.accumulated,
      x.bookValue,
      x.unposted ?? '',
    ]),
    total: ['Общо', '', '', '', '', r.total.cost, r.total.accumulated, r.total.bookValue, ''],
    note:
      diff.length === 0
        ? 'Равнява се с главната книга: сметките на активите и на амортизациите.'
        : `Разлика с главната книга: ${diff.map((x) => `${x.code} ${x.difference}`).join('; ')}.`,
  };
}

/** Accounting and tax depreciation of a year (ЗКПО чл. 54, чл. 66), for the ГДД. */
export function assetTaxYearTable(r: AssetTaxYearReport, company: string): ReportTable {
  return {
    fileName: `danachni-amortizacii-${r.year}`,
    sheetName: `Амортизации ${r.year}`,
    title: `Данъчни и счетоводни амортизации за ${r.year} г. — ${company}`,
    subtitle: `в ${r.currency} · данъчните амортизируеми активи · ЗКПО, чл. 54 и чл. 66`,
    columns: [
      { header: 'Инв. №', kind: 'text', width: 8 },
      { header: 'Наименование', kind: 'text', width: 28 },
      { header: 'Кат.', kind: 'text', width: 6 },
      { header: 'Норма, %', kind: 'text', width: 8 },
      { header: 'Счетоводна (увеличение)', group: 'Амортизация', kind: 'amount', width: 15 },
      { header: 'Данъчна (намаление)', group: 'Амортизация', kind: 'amount', width: 15 },
      { header: 'Балансова (увеличение)', group: 'Отписване', kind: 'amount', width: 15 },
      { header: 'Данъчна (намаление)', group: 'Отписване', kind: 'amount', width: 15 },
      { header: 'Данъчна стойност', kind: 'amount', width: 15 },
    ],
    rows: r.rows.map((x) => [
      x.inventoryNo,
      x.name,
      taxCategoryRoman(x.taxCategory as TaxCategory),
      x.ratePercent.replace('.', ','),
      x.accounting,
      x.tax,
      x.disposalIncrease ?? '',
      x.disposalDecrease ?? '',
      x.taxValue,
    ]),
    total: [
      'Общо',
      '',
      '',
      '',
      r.total.accounting,
      r.total.tax,
      r.total.disposalIncrease,
      r.total.disposalDecrease,
      '',
    ],
    note: 'Счетоводната е начислената в книгите за годината (чл. 54, ал. 2); данъчната е по данъчния план (чл. 54, ал. 1); при отписване — чл. 66, ал. 1 и 2.',
  };
}
