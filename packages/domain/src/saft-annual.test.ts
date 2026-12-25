import { describe, expect, it } from 'vitest';
import {
  assetTransactionXml,
  assetXml,
  placeholderAssetTransactionXml,
  saftAnnualFileName,
  saftAssetLife,
  saftMonths,
  saftSapValues,
  type SaftAsset,
} from './saft-annual';

const strip = (s: string) => s.replace(/nsSAFT:/g, '');

describe('ValuationSAP values (QA III.2)', () => {
  it('an older asset: cost at the start, improvements as additions, book values', () => {
    const v = saftSapValues({
      acquiredInYear: false,
      disposedInYear: false,
      acquisitionCost: '1000',
      costBefore: '1000',
      costAtEnd: '1200',
      accumulatedBefore: '300',
      accumulatedAtEnd: '500',
      depreciation: '200',
    });
    expect(v).toEqual({
      costBegin: '1000.00',
      costEnd: '1200.00',
      addition: '200.00',
      disposal: '0.00',
      bookValueBegin: '700.00',
      appreciation: '200.00',
      depreciation: '200.00',
      accumulated: '500.00',
      bookValueEnd: '700.00',
    });
    // Book value at the start + increases − depreciation = book value at the end.
    expect(Number(v.bookValueBegin) + Number(v.appreciation) - Number(v.depreciation)).toBe(
      Number(v.bookValueEnd),
    );
  });

  it('acquired in the year: start 0, the cost is an addition and the opening book value', () => {
    const v = saftSapValues({
      acquiredInYear: true,
      disposedInYear: false,
      acquisitionCost: '1200',
      costBefore: '0',
      costAtEnd: '1200',
      accumulatedBefore: '0',
      accumulatedAtEnd: '300',
      depreciation: '300',
    });
    expect([v.costBegin, v.addition, v.costEnd, v.bookValueBegin, v.appreciation]).toEqual([
      '0.00',
      '1200.00',
      '1200.00',
      '1200.00',
      '0.00',
    ]);
    expect(v.bookValueEnd).toBe('900.00');
  });

  it('written off in the year: the historical cost is the disposal; nothing at the end', () => {
    const v = saftSapValues({
      acquiredInYear: false,
      disposedInYear: true,
      acquisitionCost: '600',
      costBefore: '600',
      costAtEnd: '600',
      accumulatedBefore: '50',
      accumulatedAtEnd: '200',
      depreciation: '150',
    });
    expect([v.disposal, v.costEnd, v.accumulated, v.bookValueEnd]).toEqual([
      '600.00',
      '0.00',
      '0.00',
      '0.00',
    ]);
  });
});

describe('life, months, file name', () => {
  it('whole years as years with an annual norm, else months', () => {
    expect(saftAssetLife(48)).toEqual({ unit: 'AssetLifeYear', value: 4, percent: '25' });
    expect(saftAssetLife(36)).toEqual({ unit: 'AssetLifeYear', value: 3, percent: '33.33' });
    expect(saftAssetLife(30)).toEqual({ unit: 'AssetLifeMonth', value: 30, percent: '3.33' });
  });
  it('lists months or "0"', () => {
    expect(saftMonths([])).toBe('0');
    expect(saftMonths([7, 3, 3])).toBe('3,7');
  });
  it('names the annual file ЕИК_YYYY.xml (Приложение № 3, I.2)', () => {
    expect(saftAnnualFileName('999900001', 2026)).toBe('999900001_2026.xml');
  });
});

describe('XML', () => {
  const asset: SaftAsset = {
    id: 'ДА-1',
    saftCode: '204',
    description: 'Лаптоп',
    suppliers: [
      { name: 'Доставчик ООД', id: '10999900021', address: { city: 'Варна', country: 'BG' } },
    ],
    acquisitionDate: '2026-03-10',
    startUpDate: '2026-03-15',
    sapClass: '204',
    lifeMonths: 36,
    sap: saftSapValues({
      acquiredInYear: true,
      disposedInYear: false,
      acquisitionCost: '1200',
      costBefore: '0',
      costAtEnd: '1200',
      accumulatedBefore: '0',
      accumulatedAtEnd: '300',
      depreciation: '300',
    }),
    dap: {
      valuationClass: 'Материални',
      category: 4,
      das: '1200.00',
      accruedBefore: '0.00',
      taxValueBefore: '0.00',
      ratePercent: '50',
      monthChange: '0',
      monthSuspendResume: '0',
      monthWriteOffAccounting: '0',
      monthWriteOffTax: '0',
      months: 9,
      depreciation: '450.00',
      accumulated: '450.00',
      taxValueEnd: '750.00',
    },
  };
  it('keeps the XSD order of an asset', () => {
    const x = strip(assetXml(asset));
    const order = [
      'AssetID>ДА-1',
      'AccountID>204',
      'Description>Лаптоп',
      'SupplierID>10999900021',
      'DateOfAcquisition>2026-03-10',
      'StartUpDate>2026-03-15',
      'AcquisitionAndProductionCostsBegin>0.00',
      'AssetLifeYear>3',
      'AssetAddition>1200.00',
      'DepreciationPercentage>33.33',
      'ExtraordinaryDepreciationAmountForPeriod>0.00',
      'BookValueEnd>900.00',
      'CategoryTaxDepreciable>4',
      'NumberMonthsDepreciationDuring>9',
      'TaxValueEndPeriod>750.00',
    ];
    let at = -1;
    for (const o of order) {
      const i = x.indexOf(o);
      expect(i, o).toBeGreaterThan(at);
      at = i;
    }
  });
  it('a non tax depreciable asset: category 0 and "0" in the tax plan (MF.A.36)', () => {
    const x = strip(assetXml({ ...asset, dap: { ...asset.dap, category: 0 } }));
    expect(x).toContain(
      '<CategoryTaxDepreciable>0</CategoryTaxDepreciable><TaxDepreciableValue>0<',
    );
    expect(x).toContain('<TaxValueEndPeriod>0</TaxValueEndPeriod>');
  });
  it('a transaction and the placeholder', () => {
    const x = strip(
      assetTransactionXml({
        id: 'D-7-ДА-1',
        assetId: 'ДА-1',
        type: '30',
        description: 'Амортизация',
        date: '2026-04-30',
        party: null,
        transactionId: '7',
        cost: null,
        bookValueAfter: '1166.67',
        amount: '33.33',
      }),
    );
    expect(x).toContain('<AssetTransactionType>30</AssetTransactionType>');
    expect(x).toContain(
      '<AssetTransactionValuation><BookValueOnTransaction>1166.67</BookValueOnTransaction><AssetTransactionAmount>33.33<',
    );
    expect(strip(placeholderAssetTransactionXml())).toContain(
      '<AssetTransactionID>0</AssetTransactionID><AssetID>0</AssetID>',
    );
  });
});
