import { describe, expect, it } from 'vitest';
import {
  movementTypeTableXml,
  physicalStockXml,
  placeholderPhysicalStockXml,
  placeholderStockMovementXml,
  saftMovementTotals,
  saftOnDemandFileName,
  saftUnitPrice,
  stockMovementXml,
} from './saft-ondemand';

const strip = (s: string) => s.replace(/nsSAFT:/g, '');

describe('the file on request', () => {
  it('names the file ЕИК_ДД_ММ_ГГГГ_ДД_ММ_ГГГГ.xml (Приложение № 3, I.2)', () => {
    expect(saftOnDemandFileName('999900001', '2026-03-01', '2026-05-31')).toBe(
      '999900001_01_03_2026_31_05_2026.xml',
    );
  });

  it('unit price: value / quantity to two digits, 0 for an empty position', () => {
    expect(saftUnitPrice('100', '3')).toBe('33.33');
    expect(saftUnitPrice('0.05', '2')).toBe('0.03');
    expect(saftUnitPrice('0', '0')).toBe('0.00');
  });

  it('totals: received and issued from the signed quantities (SD.MG.1–3)', () => {
    expect(saftMovementTotals(['10', '-3', '2.5', '-0.000001'])).toEqual({
      lines: 4,
      received: '12.5',
      issued: '3.000001',
    });
    expect(saftMovementTotals([])).toEqual({ lines: 0, received: '0', issued: '0' });
  });

  it('keeps the XSD order of a stock position', () => {
    const x = strip(
      physicalStockXml({
        warehouse: 'ЦС',
        product: 'А-1',
        productType: '10',
        commodityCode: '0',
        ownerId: '10999900001',
        uom: 'H87',
        openingQty: '2',
        openingValue: '20.00',
        closingQty: '3',
        closingValue: '31.00',
      }),
    );
    expect(x).toBe(
      '<PhysicalStockEntry><WarehouseID>ЦС</WarehouseID><ProductCode>А-1</ProductCode>' +
        '<ProductType>10</ProductType><StockAccountCommodityCode>0</StockAccountCommodityCode>' +
        '<OwnerID>10999900001</OwnerID><UOMPhysicalStock>H87</UOMPhysicalStock>' +
        '<UOMToUOMBaseConversionFactor>1</UOMToUOMBaseConversionFactor>' +
        '<UnitPriceBegin>10.00</UnitPriceBegin><UnitPriceEnd>10.33</UnitPriceEnd>' +
        '<OpeningStockQuantity>2</OpeningStockQuantity><OpeningStockValue>20.00</OpeningStockValue>' +
        '<ClosingStockQuantity>3</ClosingStockQuantity><ClosingStockValue>31.00</ClosingStockValue>' +
        '</PhysicalStockEntry>',
    );
  });

  it('a movement: signed quantity, ShipTo before ShipFrom, document', () => {
    const x = strip(
      stockMovementXml({
        reference: '2026/7',
        date: '2026-03-10',
        postingDate: '2026-03-11',
        type: '80',
        sourceId: 'Мария',
        systemId: '2026/7',
        documentType: 'Складова разписка',
        documentNumber: '7',
        lines: [
          {
            account: '304',
            transactionId: '0',
            customerId: '10999900001',
            supplierId: '10999900001',
            shipFrom: 'ЦС',
            shipTo: null,
            product: 'А-1',
            quantity: '-2',
            uom: 'H87',
            bookValue: '20.00',
            subType: 'Вътрешен трансфер',
            comments: '',
          },
          {
            account: '304',
            transactionId: '0',
            customerId: '10999900001',
            supplierId: '10999900001',
            shipFrom: null,
            shipTo: 'МАГ',
            product: 'А-1',
            quantity: '2',
            uom: 'H87',
            bookValue: '20.00',
            subType: 'Вътрешен трансфер',
            comments: 'Към магазина',
          },
        ],
      }),
    );
    expect(x).toContain('<MovementType>80</MovementType><SourceID>Мария</SourceID>');
    expect(x).toContain('<LineNumber>1</LineNumber>');
    expect(x).toContain('<ShipFrom><WarehouseID>ЦС</WarehouseID></ShipFrom><ProductCode>');
    expect(x).toContain(
      '<SupplierID>10999900001</SupplierID><ShipTo><WarehouseID>МАГ</WarehouseID></ShipTo>',
    );
    expect(x).toContain('<Quantity>-2</Quantity>');
    expect(x).toContain('<MovementComments>Към магазина</MovementComments>');
  });

  it('placeholders and the movement types', () => {
    expect(strip(placeholderStockMovementXml())).toContain(
      '<MovementReference>0</MovementReference><MovementDate>1900-01-01</MovementDate>',
    );
    expect(strip(placeholderPhysicalStockXml('10999900001'))).toContain(
      '<WarehouseID>0</WarehouseID><ProductCode>0</ProductCode>',
    );
    expect(strip(movementTypeTableXml([{ code: '10', name: 'Покупка' }]))).toBe(
      '<MovementTypeTable><MovementTypeTableEntry><MovementType>10</MovementType>' +
        '<Description>Покупка</Description></MovementTypeTableEntry></MovementTypeTable>',
    );
  });
});
