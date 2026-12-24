/**
 * The NRA SAF-T nomenclatures (Приложение 2, SAF-T_BG_Structure_Definition; ADR-0054).
 * The data lives in app.saft_nomenclature, loaded from the official workbook; this module
 * only names the kinds and the SAF-T fields they fill, in the order the workbook lists them.
 */
export const SAFT_NOMENCLATURE_KINDS = [
  { kind: 'account', label: 'Счетоводни сметки', sheet: 'NRA_Nom_Accounts', field: 'AccountID' },
  {
    kind: 'tax',
    label: 'Данъци, осигуровки и такси',
    sheet: 'TAX-IMP',
    field: 'TaxType, TaxCode',
  },
  { kind: 'iban_format', label: 'Формати на IBAN', sheet: 'IBAN-ISO13616-1997', field: 'IBAN' },
  {
    kind: 'region',
    label: 'Области в България',
    sheet: 'ISO3166-2BG - Area Codes',
    field: 'Region',
  },
  { kind: 'country', label: 'Държави', sheet: 'ISO3166-1-CountryCodes', field: 'Country' },
  { kind: 'currency', label: 'Валути', sheet: 'ISO4217CurrCodes', field: 'CurrencyCode' },
  {
    kind: 'invoice_type',
    label: 'Видове документи',
    sheet: 'Nom_Invoice_Types',
    field: 'InvoiceType',
  },
  {
    kind: 'payment_method',
    label: 'Начини на плащане',
    sheet: 'Nom_PaymentMethod',
    field: 'PaymentMethod',
  },
  {
    kind: 'payment_mechanism',
    label: 'Механизми на плащане',
    sheet: 'Nom_PaymentMethod',
    field: 'PaymentMechanism',
  },
  { kind: 'uom', label: 'Мерни единици', sheet: 'Unit of Measure', field: 'UOM' },
  {
    kind: 'cn8',
    label: 'Комбинирана номенклатура (КН8)',
    sheet: 'NC8_TARIC',
    field: 'ProductCommodityCode',
  },
  {
    kind: 'stock_movement',
    label: 'Движения на материални запаси',
    sheet: 'Stock movement',
    field: 'MovementType',
  },
  {
    kind: 'asset_movement',
    label: 'Движения на активи',
    sheet: 'AssetMovementTypes',
    field: 'AssetTransactionType',
  },
  { kind: 'vat_tax_type', label: 'Режими по ДДС', sheet: 'VAT_TaxType', field: 'TaxType' },
  {
    kind: 'inventory_type',
    label: 'Видове материални запаси',
    sheet: 'Nom_Inventory_Types',
    field: 'ProductType',
  },
] as const;

export type SaftNomenclatureKind = (typeof SAFT_NOMENCLATURE_KINDS)[number]['kind'];

export function isSaftNomenclatureKind(v: string): v is SaftNomenclatureKind {
  return SAFT_NOMENCLATURE_KINDS.some((k) => k.kind === v);
}

export function saftKindLabel(kind: SaftNomenclatureKind): string {
  return SAFT_NOMENCLATURE_KINDS.find((k) => k.kind === kind)?.label ?? kind;
}
