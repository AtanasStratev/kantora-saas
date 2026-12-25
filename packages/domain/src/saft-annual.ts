/**
 * The SAF-T annual file: fixed assets (phase 8 step 6, ADR-0058). Pure: values and XML.
 *
 * Sources (docs/legal/saf-t):
 *  - BG_SAFT_Schema_V_1.0.3.xsd: MasterFilesAnnual/Assets, SourceDocumentsAnnual;
 *  - Приложение № 2: notes to MF.A.* and SD.AT.*; the AssetMovementTypes nomenclature;
 *  - Приложение № 3: file name ЕИК_YYYY.xml (I.2) and what the annual file contains (II.2);
 *  - „Въпроси и отговори“, версия 2, III.2 (MF.A.16–MF.A.31): historical cost at the start
 *    and the end, additions (acquisition and improvements of the year), historical cost
 *    written off, book values at the start and the end;
 *  - VS_SAMPLE_AuditFile_Annual_V_1.0.1.xml: the NRA's sample annual file.
 */
import Decimal from 'decimal.js';
import { roundHalfUp } from './rounding';
import {
  SAFT_LEN,
  addressXml,
  clip,
  el,
  opt,
  saftMoney,
  tx,
  type SaftAddress,
} from './saft-monthly';

/** Приложение № 3, I.2: ЕИК_YYYY.xml for the annual file. */
export function saftAnnualFileName(eik: string, year: number): string {
  return `${eik}_${year}.xml`;
}

/** AssetMovementTypes (SD.AT.5), the codes the program produces. */
export const SAFT_ASSET_MOVEMENT = {
  acquisition: '10',
  sale: '20',
  depreciation: '30',
  scrap: '50',
  shortage: '90',
  other: '130',
} as const;

/** MF.A.35: "Материални; Нематериални; Финансови". */
export const SAFT_ASSET_CLASS = { tangible: 'Материални', intangible: 'Нематериални' } as const;

export type SaftSapInput = {
  /** Acquired in the year of the file. */
  acquiredInYear: boolean;
  /** Written off for accounting in the year of the file. */
  disposedInYear: boolean;
  /** Historical cost at acquisition (in the file's currency). */
  acquisitionCost: Decimal.Value;
  /** Historical cost with improvements at the end of the previous year (0 if acquired now). */
  costBefore: Decimal.Value;
  /** Historical cost with improvements at the end of the year, or just before the write-off. */
  costAtEnd: Decimal.Value;
  /** Accumulated depreciation in the books at the end of the previous year. */
  accumulatedBefore: Decimal.Value;
  /** Accumulated depreciation in the books at the end of the year, or at the write-off. */
  accumulatedAtEnd: Decimal.Value;
  /** Accounting depreciation posted in the year (the 603 turnover, MF.A.27). */
  depreciation: Decimal.Value;
};

export type SaftSapValues = {
  costBegin: string;
  costEnd: string;
  addition: string;
  disposal: string;
  bookValueBegin: string;
  appreciation: string;
  depreciation: string;
  accumulated: string;
  bookValueEnd: string;
};

/**
 * ValuationSAP amounts by the NRA's answers (QA III.2):
 *   MF.A.16 the historical cost at the start (0 for an asset acquired in the year);
 *   MF.A.21 the cost of an asset acquired in the year and the improvements of the year;
 *   MF.A.23 the historical cost written off;
 *   MF.A.17 = MF.A.16 + MF.A.21 − MF.A.23;
 *   MF.A.24 the book value at the start, or of an asset acquired in the year;
 *   MF.A.28 every increase of the book value in the year (the improvements);
 *   MF.A.30 / MF.A.31 the accumulated depreciation and the book value at the end
 *   (0 after a write-off: the asset is no longer in the books, ADR-0058).
 */
export function saftSapValues(i: SaftSapInput): SaftSapValues {
  const s2 = (d: Decimal) => saftMoney(d);
  const costBefore = i.acquiredInYear ? new Decimal(0) : new Decimal(i.costBefore);
  const costAtEnd = new Decimal(i.costAtEnd);
  const disposal = i.disposedInYear ? costAtEnd : new Decimal(0);
  const bookBegin = i.acquiredInYear
    ? new Decimal(i.acquisitionCost)
    : costBefore.minus(i.accumulatedBefore);
  const appreciation = costAtEnd.minus(i.acquiredInYear ? i.acquisitionCost : costBefore);
  return {
    costBegin: s2(costBefore),
    costEnd: s2(costAtEnd.minus(disposal)),
    addition: s2(costAtEnd.minus(costBefore)),
    disposal: s2(disposal),
    bookValueBegin: s2(bookBegin),
    appreciation: s2(appreciation),
    depreciation: s2(new Decimal(i.depreciation)),
    accumulated: s2(i.disposedInYear ? new Decimal(0) : new Decimal(i.accumulatedAtEnd)),
    bookValueEnd: s2(i.disposedInYear ? new Decimal(0) : costAtEnd.minus(i.accumulatedAtEnd)),
  };
}

/**
 * MF.A.19/20 and MF.A.26: the life in years when it is whole years (annual norm), else in
 * months (monthly norm). The norm is 100 / life, to two decimals (rounding.ts).
 */
export function saftAssetLife(lifeMonths: number): {
  unit: 'AssetLifeYear' | 'AssetLifeMonth';
  value: number;
  percent: string;
} {
  const years = lifeMonths % 12 === 0 ? lifeMonths / 12 : null;
  const value = years ?? lifeMonths;
  return {
    unit: years !== null ? 'AssetLifeYear' : 'AssetLifeMonth',
    value,
    percent: roundHalfUp(new Decimal(100).div(value), 2).toFixed(),
  };
}

/** MF.A.41–MF.A.44: the months of the year (comma separated), or "0" for none. */
export function saftMonths(months: readonly number[]): string {
  const list = [...new Set(months)].filter((m) => m >= 1 && m <= 12).sort((a, b) => a - b);
  return list.length ? clip(list.join(','), SAFT_LEN.middle1) : '0';
}

export type SaftDapValues = {
  valuationClass: string;
  /** 0: not a tax depreciable asset; then every other element is "0" (MF.A.36 note). */
  category: number;
  das: string;
  accruedBefore: string;
  taxValueBefore: string;
  ratePercent: string;
  monthChange: string;
  monthSuspendResume: string;
  monthWriteOffAccounting: string;
  monthWriteOffTax: string;
  months: number;
  depreciation: string;
  accumulated: string;
  taxValueEnd: string;
};

export type SaftAssetSupplier = { name: string; id: string; address: SaftAddress };

export type SaftAsset = {
  id: string;
  saftCode: string;
  description: string;
  suppliers: readonly SaftAssetSupplier[];
  acquisitionDate: string;
  startUpDate: string | null;
  sapClass: string;
  lifeMonths: number;
  sap: SaftSapValues;
  dap: SaftDapValues;
};

const supplierXml = (s: SaftAssetSupplier) =>
  el('AssetSupplier', [
    tx('SupplierName', clip(s.name, SAFT_LEN.middle2)),
    tx('SupplierID', clip(s.id, SAFT_LEN.middle1)),
    addressXml('PostalAddress', s.address),
  ]);

/** An asset (MF.A.2–MF.A.48): depreciable, so Valuations with ValuationSAP and ValuationDAP. */
export function assetXml(a: SaftAsset): string {
  const life = saftAssetLife(a.lifeMonths);
  const s = a.sap;
  const d = a.dap;
  const none = d.category === 0;
  const z = (v: string | number) => (none ? '0' : String(v));
  return el('Asset', [
    tx('AssetID', clip(a.id, SAFT_LEN.middle1)),
    tx('AccountID', a.saftCode),
    tx('Description', clip(a.description, SAFT_LEN.long) || a.id),
    ...a.suppliers.map(supplierXml),
    tx('DateOfAcquisition', a.acquisitionDate),
    opt('StartUpDate', a.startUpDate),
    el('Valuations', [
      el('ValuationSAP', [
        tx('ValuationClass', clip(a.sapClass, SAFT_LEN.middle1)),
        tx('AcquisitionAndProductionCostsBegin', s.costBegin),
        tx('AcquisitionAndProductionCostsEnd', s.costEnd),
        tx('InvestmentSupport', '0.00'),
        tx(life.unit, String(life.value)),
        tx('AssetAddition', s.addition),
        tx('Transfers', '0.00'),
        tx('AssetDisposal', s.disposal),
        tx('BookValueBegin', s.bookValueBegin),
        tx('DepreciationMethod', 'Линеен'),
        tx('DepreciationPercentage', life.percent),
        tx('DepreciationForPeriod', s.depreciation),
        tx('AppreciationForPeriod', s.appreciation),
        el(
          'ExtraordinaryDepreciationsForPeriod',
          el('ExtraordinaryDepreciationForPeriod', [
            tx('ExtraordinaryDepreciationMethod', ' '),
            tx('ExtraordinaryDepreciationAmountForPeriod', '0.00'),
          ]),
        ),
        tx('AccumulatedDepreciation', s.accumulated),
        tx('BookValueEnd', s.bookValueEnd),
      ]),
      el('ValuationDAP', [
        tx('ValuationClass', clip(d.valuationClass, SAFT_LEN.middle1)),
        tx('CategoryTaxDepreciable', String(d.category)),
        tx('TaxDepreciableValue', z(d.das)),
        tx('AccruedTaxDepreciation', z(d.accruedBefore)),
        tx('TaxValueAsset', z(d.taxValueBefore)),
        tx('AnnualTaxDepreciationRate', z(d.ratePercent)),
        tx('MonthChangeAssetValue', z(d.monthChange)),
        tx('MonthSuspensionResumptionAccrual', z(d.monthSuspendResume)),
        tx('MonthWriteOffAccounting', z(d.monthWriteOffAccounting)),
        tx('MonthWriteOffTax', z(d.monthWriteOffTax)),
        tx('NumberMonthsDepreciationDuring', z(d.months)),
        tx('DepreciationForPeriod', z(d.depreciation)),
        tx('AccumulatedDepreciation', z(d.accumulated)),
        tx('TaxValueEndPeriod', z(d.taxValueEnd)),
      ]),
    ]),
  ]);
}

export type SaftAssetTransaction = {
  id: string;
  assetId: string;
  type: string;
  description: string;
  date: string;
  party: SaftAssetSupplier | null;
  transactionId: string;
  cost: Decimal.Value | null;
  bookValueAfter: Decimal.Value;
  amount: Decimal.Value;
};

/** AssetTransaction (SD.AT.3–SD.AT.18). */
export function assetTransactionXml(t: SaftAssetTransaction): string {
  return el('AssetTransaction', [
    tx('AssetTransactionID', clip(t.id, SAFT_LEN.middle2)),
    tx('AssetID', clip(t.assetId, SAFT_LEN.middle1)),
    tx('AssetTransactionType', t.type),
    opt('Description', clip(t.description, SAFT_LEN.long)),
    tx('AssetTransactionDate', t.date),
    t.party
      ? el('AssetSupplierCustomer', [
          tx('SupplierCustomerName', clip(t.party.name, SAFT_LEN.middle2)),
          tx('SupplierCustomerID', clip(t.party.id, SAFT_LEN.middle1)),
          addressXml('PostalAddress', t.party.address),
        ])
      : '',
    tx('TransactionID', clip(t.transactionId, SAFT_LEN.middle2)),
    el(
      'AssetTransactionValuations',
      el('AssetTransactionValuation', [
        t.cost === null ? '' : tx('AcquisitionAndProductionCostsOnTransaction', saftMoney(t.cost)),
        tx('BookValueOnTransaction', saftMoney(t.bookValueAfter)),
        tx('AssetTransactionAmount', saftMoney(t.amount)),
      ]),
    ),
  ]);
}

/**
 * The XSD wants at least one AssetTransaction; SD.AT.2 says a company without assets
 * declares NumberOfAssetTransactions 0. The placeholder follows QA IV.2.6 (ADR-0058).
 */
export function placeholderAssetTransactionXml(): string {
  return assetTransactionXml({
    id: '0',
    assetId: '0',
    type: '0',
    description: '',
    date: '1900-01-01',
    party: null,
    transactionId: '0',
    cost: null,
    bookValueAfter: 0,
    amount: 0,
  });
}
