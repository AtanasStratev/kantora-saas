/**
 * The SAF-T file on request: stock and movements of goods (phase 8 step 7, ADR-0059).
 * Pure: values and XML.
 *
 * Sources (docs/legal/saf-t):
 *  - BG_SAFT_Schema_V_1.0.3.xsd: MasterFilesOnDemand, SourceDocumentsOnDemand;
 *  - Приложение № 2: notes to MF.MT.*, MF.PS.* and SD.MG.*; the Stock_movements and
 *    Nom_Inventory_Types nomenclatures;
 *  - Приложение № 3: file name ЕИК_ДД_ММ_ГГГГ_ДД_ММ_ГГГГ.xml (I.2), contents (II.3);
 *  - „Въпроси и отговори“, версия 2, IV.2.6: one zero record in an empty section;
 *  - VS_SAMPLE_AuditFile_OnDemand_V_1.0.xml: the NRA's sample file.
 */
import Decimal from 'decimal.js';
import { roundHalfUp } from './rounding';
import { SAFT_LEN, clip, el, opt, saftMoney, saftQuantity, tx } from './saft-monthly';

const dmy = (iso: string) => `${iso.slice(8, 10)}_${iso.slice(5, 7)}_${iso.slice(0, 4)}`;

/** Приложение № 3, I.2: ЕИК_ДД_ММ_ГГГГ_ДД_ММ_ГГГГ.xml (start and end of the period). */
export function saftOnDemandFileName(eik: string, from: string, to: string): string {
  return `${eik}_${dmy(from)}_${dmy(to)}.xml`;
}

/** MF.PS.12/12.1: the unit price of a position, value / quantity to 2 digits; 0 when empty. */
export function saftUnitPrice(value: Decimal.Value, quantity: Decimal.Value): string {
  const q = new Decimal(quantity);
  return q.isZero() ? '0.00' : roundHalfUp(new Decimal(value).div(q), 2).toFixed(2);
}

/** MovementTypeTable (MF.MT.*): code and description from the nomenclature. */
export function movementTypeTableXml(types: readonly { code: string; name: string }[]): string {
  return el(
    'MovementTypeTable',
    types.map((t) =>
      el('MovementTypeTableEntry', [
        tx('MovementType', t.code),
        tx('Description', clip(t.name, SAFT_LEN.long) || t.code),
      ]),
    ),
  );
}

export type SaftPhysicalStock = {
  warehouse: string;
  product: string;
  /** Nom_Inventory_Types (MF.PS.6). */
  productType: string;
  commodityCode: string;
  /** MF.PS.9: the filer's own ID (10 + EIK). */
  ownerId: string;
  uom: string;
  openingQty: Decimal.Value;
  openingValue: Decimal.Value;
  closingQty: Decimal.Value;
  closingValue: Decimal.Value;
};

/** PhysicalStockEntry (MF.PS.2–MF.PS.16). */
export function physicalStockXml(s: SaftPhysicalStock): string {
  return el('PhysicalStockEntry', [
    tx('WarehouseID', clip(s.warehouse, SAFT_LEN.middle1)),
    tx('ProductCode', clip(s.product, SAFT_LEN.middle2)),
    tx('ProductType', s.productType),
    tx('StockAccountCommodityCode', s.commodityCode),
    tx('OwnerID', clip(s.ownerId, SAFT_LEN.middle1)),
    tx('UOMPhysicalStock', s.uom),
    tx('UOMToUOMBaseConversionFactor', '1'),
    tx('UnitPriceBegin', saftUnitPrice(s.openingValue, s.openingQty)),
    tx('UnitPriceEnd', saftUnitPrice(s.closingValue, s.closingQty)),
    tx('OpeningStockQuantity', saftQuantity(s.openingQty)),
    tx('OpeningStockValue', saftMoney(s.openingValue)),
    tx('ClosingStockQuantity', saftQuantity(s.closingQty)),
    tx('ClosingStockValue', saftMoney(s.closingValue)),
  ]);
}

/** The XSD needs one entry; a company without stock gives a zero one (IV.2.6, ADR-0059). */
export function placeholderPhysicalStockXml(ownerId: string): string {
  return physicalStockXml({
    warehouse: '0',
    product: '0',
    productType: '0',
    commodityCode: '0',
    ownerId,
    uom: 'H87',
    openingQty: 0,
    openingValue: 0,
    closingQty: 0,
    closingValue: 0,
  });
}

export type SaftStockMovementLine = {
  account: string;
  transactionId: string;
  customerId: string;
  supplierId: string;
  /** The warehouse goods leave (ShipFrom) and the one they enter (ShipTo). */
  shipFrom: string | null;
  shipTo: string | null;
  product: string;
  /** Signed: + received, − issued (SD.MG.27). */
  quantity: Decimal.Value;
  uom: string;
  bookValue: Decimal.Value;
  subType: string;
  comments: string;
};

export type SaftStockMovement = {
  reference: string;
  date: string;
  postingDate: string | null;
  type: string;
  sourceId: string;
  systemId: string;
  documentType: string;
  documentNumber: string;
  lines: readonly SaftStockMovementLine[];
};

const shipXml = (name: 'ShipTo' | 'ShipFrom', warehouse: string | null) =>
  warehouse ? el(name, tx('WarehouseID', clip(warehouse, SAFT_LEN.middle1))) : '';

/** StockMovement (SD.MG.5–SD.MG.32). */
export function stockMovementXml(m: SaftStockMovement): string {
  return el('StockMovement', [
    tx('MovementReference', clip(m.reference, SAFT_LEN.middle1)),
    tx('MovementDate', m.date),
    opt('MovementPostingDate', m.postingDate),
    tx('MovementType', m.type),
    tx('SourceID', clip(m.sourceId, SAFT_LEN.middle1) || '0'),
    tx('SystemID', clip(m.systemId, SAFT_LEN.middle1)),
    el('DocumentReference', [
      tx('DocumentType', clip(m.documentType, SAFT_LEN.middle1)),
      tx('DocumentNumber', clip(m.documentNumber, SAFT_LEN.middle1)),
    ]),
    ...m.lines.map((l, i) =>
      el('StockMovementLine', [
        tx('LineNumber', String(i + 1)),
        tx('AccountID', l.account),
        tx('TransactionID', clip(l.transactionId, SAFT_LEN.middle2)),
        tx('CustomerID', clip(l.customerId, SAFT_LEN.middle1)),
        tx('SupplierID', clip(l.supplierId, SAFT_LEN.middle1)),
        shipXml('ShipTo', l.shipTo),
        shipXml('ShipFrom', l.shipFrom),
        tx('ProductCode', clip(l.product, SAFT_LEN.middle2)),
        tx('Quantity', saftQuantity(l.quantity)),
        tx('UnitOfMeasure', l.uom),
        tx('UOMToUOMPhysicalStockConversionFactor', '1'),
        tx('BookValue', saftMoney(l.bookValue)),
        tx('MovementSubType', clip(l.subType, SAFT_LEN.middle1) || '0'),
        opt('MovementComments', clip(l.comments, SAFT_LEN.long)),
      ]),
    ),
  ]);
}

/** A period without movements: count 0 and one zero movement (IV.2.6, ADR-0059). */
export function placeholderStockMovementXml(): string {
  return stockMovementXml({
    reference: '0',
    date: '1900-01-01',
    postingDate: null,
    type: '0',
    sourceId: '0',
    systemId: '0',
    documentType: '0',
    documentNumber: '0',
    lines: [
      {
        account: '998',
        transactionId: '0',
        customerId: '0',
        supplierId: '0',
        shipFrom: null,
        shipTo: null,
        product: '0',
        quantity: 0,
        uom: 'H87',
        bookValue: 0,
        subType: '0',
        comments: '',
      },
    ],
  });
}

/**
 * SD.MG.21/22: with whom a movement is (supplier or customer), by its Stock_movements code.
 * Without a counterparty, or for an internal movement, both carry the filer's own ID.
 */
export const SAFT_STOCK_PARTY: Record<string, 'supplier' | 'customer'> = {
  '10': 'supplier',
  '50': 'supplier',
  '60': 'supplier',
  '30': 'customer',
  '40': 'customer',
  '65': 'customer',
  '150': 'customer',
};

/** Totals of MovementOfGoods (SD.MG.1–3) from the signed line quantities. */
export function saftMovementTotals(quantities: readonly Decimal.Value[]): {
  lines: number;
  received: string;
  issued: string;
} {
  let received = new Decimal(0);
  let issued = new Decimal(0);
  for (const q of quantities) {
    const d = new Decimal(q);
    if (d.isPositive() && !d.isZero()) received = received.plus(d);
    else issued = issued.plus(d.abs());
  }
  return {
    lines: quantities.length,
    received: saftQuantity(received),
    issued: saftQuantity(issued),
  };
}
