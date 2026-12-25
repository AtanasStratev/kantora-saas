import Decimal from 'decimal.js';
import { parseIban } from './iban';
import { SAFT_NO_TAX_CODE, SAFT_NO_TAX_TYPE, SAFT_PLACEHOLDER_ACCOUNT } from './saft-monthly';
import { child, children, textAt, type XmlNode } from './xml-tree';

/**
 * The check of a generated SAF-T file (phase 8 step 8, ADR-0060): the business rules of the
 * NRA package that the XSD cannot express, run on the file itself, not on the books. The
 * XSD check is in packages/db (it needs the schema and a validator); this module turns its
 * messages into Bulgarian too, so that every finding reads the same on the screen.
 *
 * Sources: Приложение № 2 (SAF-T_BG_Structure_Definition_V_1.0.3.xlsx), columns
 * "Синтактични/Семантични валидационни правила" and "Бележки"; the rule id of each finding
 * is the row id there (GL.1, SD.P.1, MF.GLA.9 …). Placeholders follow Q&A IV.2.6 and the
 * TAX-IMP note ("000"/"000000"), as the writers do (ADR-0057).
 */

/** What a finding points at, so that the screen can link to the place to fix it. */
export type SaftCheckRef =
  | { kind: 'account'; code: string }
  | { kind: 'party'; id: string }
  | { kind: 'entry'; number: string }
  | { kind: 'asset'; id: string }
  | { kind: 'movement'; reference: string }
  | { kind: 'product'; code: string }
  | { kind: 'company' };

export type SaftCheckIssue = {
  /** Row id of the rule in Приложение № 2, or "XSD" for the schema. */
  rule: string;
  message: string;
  /** Where in the file: AuditFile/…/Transaction[3]/TransactionLine[2]. */
  path: string;
  ref?: SaftCheckRef | undefined;
};

/** The NRA nomenclatures of the file's version, by kind (app.saft_nomenclature). */
export type SaftCheckCodes = {
  account: ReadonlySet<string>;
  /** TaxCode → TaxType of the TAX-IMP sheet. */
  tax: ReadonlyMap<string, string>;
  invoiceType: ReadonlySet<string>;
  paymentMethod: ReadonlySet<string>;
  paymentMechanism: ReadonlySet<string>;
  stockMovement: ReadonlySet<string>;
  assetMovement: ReadonlySet<string>;
  vatTaxType: ReadonlySet<string>;
  inventoryType: ReadonlySet<string>;
  uom: ReadonlySet<string>;
  country: ReadonlySet<string>;
  region: ReadonlySet<string>;
  currency: ReadonlySet<string>;
  cn8: ReadonlySet<string>;
  /** Country code → IBAN length (IBAN-ISO13616-1997 sheet). */
  ibanLength: ReadonlyMap<string, number>;
};

export type SaftFileKind = 'M' | 'A' | 'D';

const PLACEHOLDER_DATE = '1900-01-01';
const show = (v: string) => (v.length > 60 ? `${v.slice(0, 57)}…` : v);
const dec = (v: string): Decimal | null => {
  try {
    return v === '' ? null : new Decimal(v);
  } catch {
    return null;
  }
};
const sum = (values: Decimal[]) => values.reduce((a, b) => a.plus(b), new Decimal(0));
const money = (d: Decimal) => d.toFixed(2);

/** A child element together with its path, the way findings name places in the file. */
type At = { node: XmlNode; path: string };

function kids(at: At, name: string): At[] {
  const list = children(at.node, name);
  return list.map((node, i) => ({
    node,
    path: `${at.path}/${name}${list.length > 1 ? `[${i + 1}]` : ''}`,
  }));
}
function kid(at: At | undefined, ...names: string[]): At | undefined {
  let cur = at;
  for (const name of names) cur = cur ? kids(cur, name)[0] : undefined;
  return cur;
}
/** Amount/Amount of DebitAmount, TaxAmount … ('' when absent). */
const amountOf = (n: XmlNode | undefined, name: string) => textAt(n, name, 'Amount');

/** The party id that a document or line names, '0' meaning none (Q&A IV.2.6). */
const partyRef = (id: string): SaftCheckRef | undefined =>
  id && id !== '0' ? { kind: 'party', id } : undefined;

// ---------------------------------------------------------------------------------------
// Control totals
// ---------------------------------------------------------------------------------------

/**
 * A section whose declared count is 0 still carries one placeholder record (Q&A IV.2.6):
 * it is not counted, and its amounts must be zero.
 */
function counted(
  out: SaftCheckIssue[],
  rule: string,
  label: string,
  path: string,
  declared: string,
  actual: number,
  placeholder: boolean,
) {
  const n = Number(declared);
  if (!/^\d+$/.test(declared)) {
    out.push({ rule, path, message: `${label}: броят „${show(declared)}“ не е цяло число.` });
  } else if (n === 0 && placeholder) {
    // The placeholder record of an empty section: nothing to count.
  } else if (n !== actual) {
    out.push({
      rule,
      path,
      message: `${label}: обявени са ${n}, а във файла има ${actual}.`,
    });
  }
}

function totalMatches(
  out: SaftCheckIssue[],
  rule: string,
  label: string,
  path: string,
  declared: string,
  actual: Decimal,
) {
  const d = dec(declared);
  if (!d || !d.eq(actual)) {
    out.push({
      rule,
      path,
      message: `${label}: обявено ${show(declared)}, а сборът на редовете е ${money(actual)}.`,
    });
  }
}

function glRules(root: At, out: SaftCheckIssue[]) {
  const gl = kid(root, 'GeneralLedgerEntries');
  if (!gl) return;
  const transactions = kids(gl, 'Journal').flatMap((j) => kids(j, 'Transaction'));
  let debit = new Decimal(0);
  let credit = new Decimal(0);
  let placeholder = false;
  for (const t of transactions) {
    const number = textAt(t.node, 'TransactionID');
    const ref: SaftCheckRef = { kind: 'entry', number };
    if (textAt(t.node, 'TransactionDate') === PLACEHOLDER_DATE) placeholder = true;
    let td = new Decimal(0);
    let tc = new Decimal(0);
    for (const line of kids(t, 'TransactionLine')) {
      const d = child(line.node, 'DebitAmount');
      const c = child(line.node, 'CreditAmount');
      if ((d ? 1 : 0) + (c ? 1 : 0) !== 1) {
        out.push({
          rule: 'GL.31',
          path: line.path,
          ref,
          message: `Запис ${number}: редът трябва да има или дебит, или кредит, не и двете.`,
        });
      }
      td = td.plus(dec(amountOf(line.node, 'DebitAmount')) ?? 0);
      tc = tc.plus(dec(amountOf(line.node, 'CreditAmount')) ?? 0);
    }
    if (!td.eq(tc)) {
      out.push({
        rule: 'GL.31',
        path: t.path,
        ref,
        message: `Запис ${number}: дебит ${money(td)} не е равен на кредит ${money(tc)}.`,
      });
    }
    debit = debit.plus(td);
    credit = credit.plus(tc);
  }
  const declared = textAt(gl.node, 'NumberOfEntries');
  counted(
    out,
    'GL.1',
    'Записи в главната книга',
    `${gl.path}/NumberOfEntries`,
    declared,
    transactions.length,
    placeholder && transactions.length === 1,
  );
  const dTotal = textAt(gl.node, 'TotalDebit');
  const cTotal = textAt(gl.node, 'TotalCredit');
  totalMatches(out, 'GL.2', 'Общо дебит в главната книга', `${gl.path}/TotalDebit`, dTotal, debit);
  totalMatches(
    out,
    'GL.3',
    'Общо кредит в главната книга',
    `${gl.path}/TotalCredit`,
    cTotal,
    credit,
  );
}

/**
 * MF.GLA.9–12: a balance is either debit or credit, never both; and the movement of each
 * account in the file (closing − opening) equals its turnover in GeneralLedgerEntries.
 */
function accountRules(root: At, out: SaftCheckIssue[]) {
  const master = kid(root, 'MasterFilesMonthly');
  const accounts = master ? kids(kid(master, 'GeneralLedgerAccounts') ?? master, 'Account') : [];
  if (accounts.length === 0) return;
  const turnover = new Map<string, Decimal>();
  const gl = kid(root, 'GeneralLedgerEntries');
  for (const j of gl ? kids(gl, 'Journal') : []) {
    for (const t of kids(j, 'Transaction')) {
      for (const line of kids(t, 'TransactionLine')) {
        const id = textAt(line.node, 'AccountID');
        const d = dec(amountOf(line.node, 'DebitAmount')) ?? new Decimal(0);
        const c = dec(amountOf(line.node, 'CreditAmount')) ?? new Decimal(0);
        turnover.set(id, (turnover.get(id) ?? new Decimal(0)).plus(d).minus(c));
      }
    }
  }
  const movement = new Map<string, Decimal>();
  for (const a of accounts) {
    const code = textAt(a.node, 'AccountID');
    const ref: SaftCheckRef = { kind: 'account', code };
    const side = (when: 'Opening' | 'Closing') => {
      const d = child(a.node, `${when}DebitBalance`);
      const c = child(a.node, `${when}CreditBalance`);
      if (d && c) {
        out.push({
          rule: when === 'Opening' ? 'MF.GLA.9' : 'MF.GLA.11',
          path: a.path,
          ref,
          message: `Сметка ${code}: ${when === 'Opening' ? 'началното' : 'крайното'} салдо е и дебитно, и кредитно.`,
        });
      }
      return (dec(d?.text.trim() ?? '') ?? new Decimal(0)).minus(
        dec(c?.text.trim() ?? '') ?? new Decimal(0),
      );
    };
    const opening = side('Opening');
    const closing = side('Closing');
    movement.set(code, (movement.get(code) ?? new Decimal(0)).plus(closing.minus(opening)));
  }
  for (const [code, m] of movement) {
    const t = turnover.get(code) ?? new Decimal(0);
    if (!m.eq(t)) {
      out.push({
        rule: 'MF.GLA.12',
        path: `${root.path}/MasterFilesMonthly/GeneralLedgerAccounts`,
        ref: { kind: 'account', code },
        message: `Сметка ${code}: салдата се променят с ${money(m)}, а оборотът в записите е ${money(t)}.`,
      });
    }
  }
  for (const [code, t] of turnover) {
    if (!movement.has(code) && code !== SAFT_PLACEHOLDER_ACCOUNT) {
      out.push({
        rule: 'GL.24',
        path: `${root.path}/GeneralLedgerEntries`,
        ref: { kind: 'account', code },
        message: `Сметка ${code} има обороти (${money(t)}), но я няма в списъка на сметките.`,
      });
    }
  }
}

function invoiceRules(root: At, out: SaftCheckIssue[]) {
  const docs = kid(root, 'SourceDocumentsMonthly');
  if (!docs) return;
  for (const [tag, id, label] of [
    ['SalesInvoices', 'SD.SI', 'Фактури за продажби'],
    ['PurchaseInvoices', 'SD.PI', 'Фактури за покупки'],
  ] as const) {
    const section = kid(docs, tag);
    if (!section) continue;
    const invoices = kids(section, 'Invoice');
    let debit = new Decimal(0);
    let credit = new Decimal(0);
    let placeholder = false;
    for (const inv of invoices) {
      const number = textAt(inv.node, 'InvoiceNo');
      const ref: SaftCheckRef = { kind: 'entry', number: textAt(inv.node, 'TransactionID') };
      if (textAt(inv.node, 'InvoiceDate') === PLACEHOLDER_DATE) placeholder = true;
      let net = new Decimal(0);
      for (const line of kids(inv, 'InvoiceLine')) {
        const amount = dec(amountOf(line.node, 'InvoiceLineAmount')) ?? new Decimal(0);
        net = net.plus(amount);
        if (textAt(line.node, 'DebitCreditIndicator') === 'C') credit = credit.plus(amount);
        else debit = debit.plus(amount);
      }
      const totals = kid(inv, 'InvoiceDocumentTotals');
      if (!totals) continue;
      const tax = sum(
        kids(totals, 'TaxInformationTotals').map(
          (t) => dec(amountOf(t.node, 'TaxAmount')) ?? new Decimal(0),
        ),
      );
      const declaredNet = dec(textAt(totals.node, 'NetTotal'));
      const declaredGross = dec(textAt(totals.node, 'GrossTotal'));
      if (!declaredNet?.eq(net)) {
        out.push({
          rule: 'S.I.66',
          path: `${totals.path}/NetTotal`,
          ref,
          message: `${label}, № ${number}: сумата без ДДС е ${textAt(totals.node, 'NetTotal')}, а редовете дават ${money(net)}.`,
        });
      }
      if (declaredNet && !declaredGross?.eq(declaredNet.plus(tax))) {
        out.push({
          rule: 'S.I.67',
          path: `${totals.path}/GrossTotal`,
          ref,
          message: `${label}, № ${number}: общата сума ${textAt(totals.node, 'GrossTotal')} не е равна на ${money(declaredNet)} + ДДС ${money(tax)}.`,
        });
      }
    }
    counted(
      out,
      `${id}.1`,
      label,
      `${section.path}/NumberOfEntries`,
      textAt(section.node, 'NumberOfEntries'),
      invoices.length,
      placeholder && invoices.length === 1,
    );
    totalMatches(
      out,
      `${id}.2`,
      `${label}, общо дебит`,
      `${section.path}/TotalDebit`,
      textAt(section.node, 'TotalDebit'),
      debit,
    );
    totalMatches(
      out,
      `${id}.3`,
      `${label}, общо кредит`,
      `${section.path}/TotalCredit`,
      textAt(section.node, 'TotalCredit'),
      credit,
    );
  }
}

function paymentRules(root: At, out: SaftCheckIssue[]) {
  const section = kid(root, 'SourceDocumentsMonthly', 'Payments');
  if (!section) return;
  const payments = kids(section, 'Payment');
  let lines = 0;
  let debit = new Decimal(0);
  let credit = new Decimal(0);
  let placeholder = false;
  for (const p of payments) {
    if (textAt(p.node, 'TransactionDate') === PLACEHOLDER_DATE) placeholder = true;
    for (const line of kids(p, 'PaymentLine')) {
      lines++;
      const amount = dec(amountOf(line.node, 'PaymentLineAmount')) ?? new Decimal(0);
      if (textAt(line.node, 'DebitCreditIndicator') === 'C') credit = credit.plus(amount);
      else debit = debit.plus(amount);
    }
  }
  // SD.P.1 counts the lines of all payments, not the payments.
  counted(
    out,
    'SD.P.1',
    'Редове на плащанията',
    `${section.path}/NumberOfEntries`,
    textAt(section.node, 'NumberOfEntries'),
    lines,
    placeholder && payments.length === 1,
  );
  const td = textAt(section.node, 'TotalDebit');
  const tc = textAt(section.node, 'TotalCredit');
  totalMatches(out, 'SD.P.2', 'Плащания, общо дебит', `${section.path}/TotalDebit`, td, debit);
  totalMatches(out, 'SD.P.3', 'Плащания, общо кредит', `${section.path}/TotalCredit`, tc, credit);
}

function stockRules(root: At, out: SaftCheckIssue[]) {
  const section = kid(root, 'SourceDocumentsOnDemand', 'MovementOfGoods');
  if (!section) return;
  const movements = kids(section, 'StockMovement');
  let lines = 0;
  let received = new Decimal(0);
  let issued = new Decimal(0);
  let placeholder = false;
  for (const m of movements) {
    if (textAt(m.node, 'MovementDate') === PLACEHOLDER_DATE) placeholder = true;
    for (const line of kids(m, 'StockMovementLine')) {
      lines++;
      const q = dec(textAt(line.node, 'Quantity')) ?? new Decimal(0);
      if (q.gt(0)) received = received.plus(q);
      else issued = issued.plus(q.abs());
    }
  }
  counted(
    out,
    'SD.MG.1',
    'Редове на движенията на стоки',
    `${section.path}/NumberOfMovementLines`,
    textAt(section.node, 'NumberOfMovementLines'),
    lines,
    placeholder && movements.length === 1,
  );
  const quantity = (rule: string, tag: string, label: string, actual: Decimal) => {
    const d = dec(textAt(section.node, tag));
    if (!d?.eq(actual)) {
      out.push({
        rule,
        path: `${section.path}/${tag}`,
        message: `${label}: обявено ${show(textAt(section.node, tag))}, а редовете дават ${actual.toString()}.`,
      });
    }
  };
  quantity('SD.MG.2', 'TotalQuantityReceived', 'Получено количество', received);
  quantity('SD.MG.3', 'TotalQuantityIssued', 'Изписано количество', issued);
}

function assetTransactionRules(root: At, out: SaftCheckIssue[]) {
  const section = kid(root, 'SourceDocumentsAnnual', 'AssetTransactions');
  if (!section) return;
  const list = kids(section, 'AssetTransaction');
  const placeholder =
    list.length === 1 && textAt(list[0]?.node, 'AssetTransactionDate') === PLACEHOLDER_DATE;
  counted(
    out,
    'SD.AT.1',
    'Транзакции с активи',
    `${section.path}/NumberOfAssetTransactions`,
    textAt(section.node, 'NumberOfAssetTransactions'),
    list.length,
    placeholder,
  );
}

// ---------------------------------------------------------------------------------------
// Master data and references
// ---------------------------------------------------------------------------------------

/** MF.A.19/20: the life of an asset is in years or in months, not both. */
function assetRules(root: At, out: SaftCheckIssue[]) {
  const assets = kid(root, 'MasterFilesAnnual', 'Assets');
  for (const a of assets ? kids(assets, 'Asset') : []) {
    const id = textAt(a.node, 'AssetID');
    for (const v of kids(a, 'Valuations').flatMap((x) => [
      ...kids(x, 'ValuationSAP'),
      ...kids(x, 'ValuationDAP'),
    ])) {
      if (child(v.node, 'AssetLifeYear') && child(v.node, 'AssetLifeMonth')) {
        out.push({
          rule: 'MF.A.19',
          path: v.path,
          ref: { kind: 'asset', id },
          message: `Актив ${id}: срокът е и в години, и в месеци.`,
        });
      }
    }
  }
}

/** MF.P.10/11: the same base and standard unit means factor 1, different units not 1. */
function productRules(root: At, out: SaftCheckIssue[]) {
  const master = kid(root, 'MasterFilesMonthly') ?? kid(root, 'MasterFilesOnDemand');
  const products = master ? kid(master, 'Products') : undefined;
  for (const p of products ? kids(products, 'Product') : []) {
    const code = textAt(p.node, 'ProductCode');
    const base = textAt(p.node, 'UOMBase');
    const standard = textAt(p.node, 'UOMStandard');
    const factor = dec(textAt(p.node, 'UOMToUOMBaseConversionFactor'));
    if (!base || !standard || !factor) continue;
    const one = factor.eq(1);
    if ((base === standard) !== one) {
      out.push({
        rule: 'MF.P.11',
        path: p.path,
        ref: { kind: 'product', code },
        message:
          base === standard
            ? `Артикул ${code}: еднакви мерни единици, а коефициентът не е 1.`
            : `Артикул ${code}: различни мерни единици с коефициент 1.`,
      });
    }
  }
}

/** Every party, account and product a record names is in the master files of the file. */
function referenceRules(root: At, out: SaftCheckIssue[]) {
  const master =
    kid(root, 'MasterFilesMonthly') ??
    kid(root, 'MasterFilesOnDemand') ??
    kid(root, 'MasterFilesAnnual');
  if (!master) return;
  const ids = (section: string, item: string, id: string) => {
    const s = kid(master, section);
    return s ? new Set(kids(s, item).map((x) => textAt(x.node, id))) : null;
  };
  const customers = ids('Customers', 'Customer', 'CustomerID');
  const suppliers = ids('Suppliers', 'Supplier', 'SupplierID');
  const products = ids('Products', 'Product', 'ProductCode');
  // The filer itself ("10" + its EIK) stands for an operation without a counterparty
  // (Q&A GL.19, GL.20): it is not in the lists of customers and suppliers.
  const own = `10${textAt(root.node, 'Header', 'Company', 'RegistrationNumber')}`;
  const seen = new Set<string>();
  const once = (key: string) => (seen.has(key) ? false : (seen.add(key), true));
  const walk = (at: At, entry: string | undefined) => {
    const here =
      at.node.name === 'Transaction' || at.node.name === 'Invoice' || at.node.name === 'Payment'
        ? textAt(at.node, 'TransactionID')
        : entry;
    for (const c of at.node.children) {
      if (c.children.length > 0) {
        walk({ node: c, path: `${at.path}/${c.name}` }, here);
        continue;
      }
      const v = c.text.trim();
      if (!v || v === '0' || v === own) continue;
      const ref = here ? ({ kind: 'entry', number: here } as const) : undefined;
      if (c.name === 'CustomerID' && customers && !customers.has(v) && once(`C${v}`)) {
        out.push({
          rule: 'MF.C.3',
          path: `${at.path}/CustomerID`,
          ref: partyRef(v) ?? ref,
          message: `Клиент ${v} е посочен в запис, но го няма в списъка на клиентите.`,
        });
      }
      if (c.name === 'SupplierID' && suppliers && !suppliers.has(v) && once(`S${v}`)) {
        out.push({
          rule: 'MF.S.3',
          path: `${at.path}/SupplierID`,
          ref: partyRef(v) ?? ref,
          message: `Доставчик ${v} е посочен в запис, но го няма в списъка на доставчиците.`,
        });
      }
      if (c.name === 'ProductCode' && products && !products.has(v) && once(`P${v}`)) {
        out.push({
          rule: 'MF.P.2',
          path: `${at.path}/ProductCode`,
          ref: { kind: 'product', code: v },
          message: `Артикул ${v} е посочен в запис, но го няма в списъка на артикулите.`,
        });
      }
    }
  };
  for (const s of ['GeneralLedgerEntries', 'SourceDocumentsMonthly', 'SourceDocumentsOnDemand']) {
    const at = kid(root, s);
    if (at) walk(at, undefined);
  }
}

/**
 * Codes against the NRA nomenclatures of the version. Element names carry the meaning;
 * TaxType depends on where it stands (a tax registration or a tax line).
 */
function codeRules(root: At, codes: SaftCheckCodes, out: SaftCheckIssue[]) {
  const taxTypes = new Set([...codes.tax.values(), SAFT_NO_TAX_TYPE]);
  type Check = { set: ReadonlySet<string>; label: string; rule: string; allow?: string[] };
  const simple: Record<string, Check> = {
    AccountID: {
      set: codes.account,
      label: 'сметка',
      rule: 'MF.GLA.2',
      allow: [SAFT_PLACEHOLDER_ACCOUNT],
    },
    InvoiceType: { set: codes.invoiceType, label: 'вид документ', rule: 'S.I.9' },
    PaymentMethod: { set: codes.paymentMethod, label: 'начин на плащане', rule: 'SD.P.10' },
    PaymentMechanism: {
      set: codes.paymentMechanism,
      label: 'механизъм на плащане',
      rule: 'S.I.63',
    },
    MovementType: { set: codes.stockMovement, label: 'вид движение на стоки', rule: 'MF.MT.2' },
    AssetTransactionType: {
      set: codes.assetMovement,
      label: 'вид транзакция с актив',
      rule: 'SD.AT.5',
    },
    ProductType: { set: codes.inventoryType, label: 'вид запас', rule: 'MF.PS.4' },
    UnitOfMeasure: { set: codes.uom, label: 'мерна единица', rule: 'MF.UOM.2' },
    UOMBase: { set: codes.uom, label: 'мерна единица', rule: 'MF.P.9' },
    UOMStandard: { set: codes.uom, label: 'мерна единица', rule: 'MF.P.10' },
    UOMPhysicalStock: { set: codes.uom, label: 'мерна единица', rule: 'MF.PS.9' },
    InvoiceUOM: { set: codes.uom, label: 'мерна единица', rule: 'S.I.40' },
    Country: { set: codes.country, label: 'държава', rule: 'MF.TT.12', allow: ['00'] },
    AuditFileCountry: { set: codes.country, label: 'държава', rule: 'S.H.2' },
    Region: { set: codes.region, label: 'област', rule: 'S.H.3' },
    AuditFileRegion: { set: codes.region, label: 'област', rule: 'S.H.3' },
    CurrencyCode: { set: codes.currency, label: 'валута', rule: 'S.AM.2' },
    DefaultCurrencyCode: { set: codes.currency, label: 'валута', rule: 'S.H.9' },
    ProductCommodityCode: { set: codes.cn8, label: 'код по КН', rule: 'MF.P.6' },
    StockAccountCommodityCode: { set: codes.cn8, label: 'код по КН', rule: 'MF.PS.8' },
  };
  const seen = new Set<string>();
  const report = (rule: string, path: string, key: string, message: string, ref?: SaftCheckRef) => {
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ rule, path, message, ...(ref ? { ref } : {}) });
  };
  const walk = (at: At, ctx: SaftCheckRef | undefined) => {
    let here = ctx;
    const name = at.node.name;
    if (name === 'Transaction' || name === 'Invoice' || name === 'Payment') {
      here = { kind: 'entry', number: textAt(at.node, 'TransactionID') };
    } else if (name === 'Asset' || name === 'AssetTransaction') {
      here = { kind: 'asset', id: textAt(at.node, 'AssetID') };
    } else if (name === 'StockMovement') {
      here = { kind: 'movement', reference: textAt(at.node, 'MovementReference') };
    } else if (name === 'Product' || name === 'PhysicalStockEntry') {
      here = { kind: 'product', code: textAt(at.node, 'ProductCode') };
    } else if (name === 'Header') {
      here = { kind: 'company' };
    }
    const counts = new Map<string, number>();
    for (const c of at.node.children) counts.set(c.name, (counts.get(c.name) ?? 0) + 1);
    const index = new Map<string, number>();
    for (const c of at.node.children) {
      const i = (index.get(c.name) ?? 0) + 1;
      index.set(c.name, i);
      const path = `${at.path}/${c.name}${(counts.get(c.name) ?? 0) > 1 ? `[${i}]` : ''}`;
      if (c.children.length > 0) {
        walk({ node: c, path }, here);
        continue;
      }
      const v = c.text.trim();
      if (!v || v === '0') continue;
      if (c.name === 'TaxType') {
        const reg = name === 'TaxRegistration';
        const ok = reg ? codes.vatTaxType.has(v) : taxTypes.has(v);
        if (!ok) {
          report(
            reg ? 'S.TID.2' : 'S.TI.1',
            path,
            `TaxType|${v}`,
            `Неизвестен вид данък „${show(v)}“ (номенклатура на НАП).`,
            here,
          );
        }
        continue;
      }
      if (c.name === 'TaxCode') {
        const type = textAt(at.node, 'TaxType');
        const known = v === SAFT_NO_TAX_CODE ? SAFT_NO_TAX_TYPE : codes.tax.get(v);
        if (known === undefined) {
          report('S.TI.2', path, `TaxCode|${v}`, `Неизвестен данъчен код „${show(v)}“.`, here);
        } else if (type && known !== type) {
          report(
            'S.TI.2',
            path,
            `TaxCode|${v}|${type}`,
            `Данъчен код ${v} е от вид ${known}, а е записан с вид ${type}.`,
            here,
          );
        }
        continue;
      }
      if (c.name === 'IBANNumber') {
        const p = parseIban(v);
        const len = codes.ibanLength.get(v.slice(0, 2));
        if (!p.ok || (len !== undefined && v.length !== len)) {
          report(
            'S.BA.1',
            path,
            `IBAN|${v}`,
            p.ok ? `IBAN с дължина ${v.length}, а за ${v.slice(0, 2)} е ${len}.` : p.error,
            here,
          );
        }
        continue;
      }
      const check = simple[c.name];
      if (!check || check.set.has(v) || check.allow?.includes(v)) continue;
      // The analytic NRA code of a line also links to the mapping screen.
      const ref: SaftCheckRef | undefined =
        c.name === 'AccountID' ? { kind: 'account', code: v } : here;
      report(
        check.rule,
        path,
        `${c.name}|${v}`,
        `Непозната ${check.label} „${show(v)}“: няма я в номенклатурата на НАП.`,
        ref,
      );
    }
  };
  walk(root, undefined);
}

function headerRules(root: At, kind: SaftFileKind, out: SaftCheckIssue[]) {
  const header = kid(root, 'Header');
  const comment = textAt(header?.node, 'HeaderComment');
  if (comment !== kind) {
    out.push({
      rule: 'S.H.11',
      path: `${root.path}/Header/HeaderComment`,
      ref: { kind: 'company' },
      message: `Видът на файла е „${show(comment)}“, а трябва да е „${kind}“.`,
    });
  }
  const start = textAt(header?.node, 'SelectionCriteria', 'SelectionStartDate');
  const end = textAt(header?.node, 'SelectionCriteria', 'SelectionEndDate');
  if (start && end && start > end) {
    out.push({
      rule: 'S.SC.3',
      path: `${root.path}/Header/SelectionCriteria`,
      message: `Началото на периода ${start} е след края му ${end}.`,
    });
  }
}

/**
 * All business rules on a parsed file. The tree comes from parseXml (xml-tree.ts); the
 * findings are in file order of the sections, each with the rule id and a reference.
 */
export function saftBusinessRules(
  file: XmlNode,
  kind: SaftFileKind,
  codes: SaftCheckCodes,
): SaftCheckIssue[] {
  const out: SaftCheckIssue[] = [];
  const root: At = { node: file, path: file.name };
  headerRules(root, kind, out);
  codeRules(root, codes, out);
  accountRules(root, out);
  productRules(root, out);
  assetRules(root, out);
  referenceRules(root, out);
  glRules(root, out);
  invoiceRules(root, out);
  paymentRules(root, out);
  stockRules(root, out);
  assetTransactionRules(root, out);
  return out;
}

// ---------------------------------------------------------------------------------------
// XSD messages
// ---------------------------------------------------------------------------------------

/**
 * The file with every opening tag on its own line, so that a schema error's line number
 * names one element. Only the whitespace between a closing and an opening tag changes,
 * which the schema ignores (element-only content); text values stay as they are.
 */
export function saftLinedXml(xml: string): string {
  return xml.replace(/>\s*<(?![/!?])/g, '>\n<');
}

/**
 * The path of the element on each line of saftLinedXml: index 0 is line 1. Lines without
 * an opening tag (the XML declaration) get ''.
 */
export function saftLinePaths(lined: string): string[] {
  const out: string[] = [];
  const stack: { name: string; counts: Map<string, number>; path: string }[] = [];
  const tag = /<(\/?)([A-Za-z_][\w.-]*:)?([A-Za-z_][\w.-]*)[^>]*?(\/?)>/g;
  const lines = lined.split('\n');
  for (const line of lines) {
    let path = '';
    for (const m of line.matchAll(tag)) {
      const closing = m[1] === '/';
      const name = m[3] ?? '';
      if (closing) {
        stack.pop();
        continue;
      }
      const parent = stack[stack.length - 1];
      const n = (parent?.counts.get(name) ?? 0) + 1;
      parent?.counts.set(name, n);
      const p = parent ? `${parent.path}/${name}[${n}]` : name;
      if (!path) path = p;
      if (m[4] !== '/') stack.push({ name, counts: new Map(), path: p });
    }
    out.push(path);
  }
  return out;
}

/** The node at a path of saftLinePaths with its ancestors, root first. */
export function saftNodesAt(file: XmlNode, path: string): XmlNode[] {
  const parts = path.split('/');
  if (parts[0] !== file.name) return [];
  const out: XmlNode[] = [file];
  let cur = file;
  for (const part of parts.slice(1)) {
    const m = /^(.+)\[(\d+)\]$/.exec(part);
    const name = m?.[1] ?? part;
    const n = Number(m?.[2] ?? 1);
    const next = children(cur, name)[n - 1];
    if (!next) break;
    out.push(next);
    cur = next;
  }
  return out;
}

/** The nearest record of the file that a screen can show, for a node and its ancestors. */
export function saftRefOf(nodes: XmlNode[]): SaftCheckRef | undefined {
  for (const n of [...nodes].reverse()) {
    switch (n.name) {
      case 'Transaction':
      case 'Invoice':
      case 'Payment':
        return { kind: 'entry', number: textAt(n, 'TransactionID') };
      case 'Asset':
      case 'AssetTransaction':
        return { kind: 'asset', id: textAt(n, 'AssetID') };
      case 'StockMovement':
        return { kind: 'movement', reference: textAt(n, 'MovementReference') };
      case 'Customer':
        return partyRef(textAt(n, 'CustomerID'));
      case 'Supplier':
        return partyRef(textAt(n, 'SupplierID'));
      case 'Account':
        return { kind: 'account', code: textAt(n, 'AccountID') };
      case 'Product':
      case 'PhysicalStockEntry':
        return { kind: 'product', code: textAt(n, 'ProductCode') };
      case 'Header':
        return { kind: 'company' };
    }
  }
  return undefined;
}

const local = (s: string) => s.replace(/\{[^}]*\}/g, '');
const names = (list: string) =>
  list
    .split(',')
    .map((x) => `„${local(x).trim()}“`)
    .join(', ');

/**
 * A libxml2 schema message in Bulgarian. The common kinds are translated; anything else
 * keeps the original text after a Bulgarian lead, so that no finding is lost.
 */
export function saftSchemaMessage(raw: string): string {
  const msg = raw.replace(/^Schemas validity error\s*:\s*/, '').trim();
  const el = /^Element '([^']+)'(?:, attribute '([^']+)')?:\s*/.exec(msg);
  const name = el ? `„${local(el[1] ?? '')}“` : '';
  const rest = el ? msg.slice(el[0].length) : msg;
  let m: RegExpExecArray | null;
  if (
    (m = /^This element is not expected\. Expected is (?:one of )?\( ?(.+?) ?\)\.?$/.exec(rest))
  ) {
    return `Елементът ${name} не е на мястото си: очаква се ${names(m[1] ?? '')}.`;
  }
  if (/^This element is not expected\.?$/.test(rest)) {
    return `Елементът ${name} не е на мястото си.`;
  }
  if ((m = /^Missing child element\(s\)\. Expected is (?:one of )?\( ?(.+?) ?\)\.?$/.exec(rest))) {
    return `В ${name} липсва задължителен елемент ${names(m[1] ?? '')}.`;
  }
  if (
    (m =
      /^\[facet 'maxLength'\] The value '(.*)' has a length of '(\d+)'; this exceeds the allowed maximum length of '(\d+)'/.exec(
        rest,
      ))
  ) {
    return `${name}: стойността е дълга ${m[2]} знака, а са позволени до ${m[3]}.`;
  }
  if (
    (m =
      /^\[facet 'minLength'\] The value '(.*)' has a length of '(\d+)'; this underruns the allowed minimum length of '(\d+)'/.exec(
        rest,
      ))
  ) {
    return `${name}: стойността е по-къса от позволените ${m[3]} знака.`;
  }
  if ((m = /^\[facet 'pattern'\] The value '(.*)' is not accepted by the pattern/.exec(rest))) {
    return `${name}: стойността „${show(m[1] ?? '')}“ не е в позволения формат.`;
  }
  if ((m = /^\[facet 'enumeration'\] The value '(.*)' is not an element of the set/.exec(rest))) {
    return `${name}: стойността „${show(m[1] ?? '')}“ не е от позволените.`;
  }
  if ((m = /^\[facet '(totalDigits|fractionDigits)'\] The value '(.*)'/.exec(rest))) {
    return `${name}: числото „${show(m[2] ?? '')}“ има твърде много ${m[1] === 'fractionDigits' ? 'знаци след точката' : 'цифри'}.`;
  }
  if (
    (m = /^\[facet '(minInclusive|maxInclusive|minExclusive|maxExclusive)'\] The value '(.*)'/.exec(
      rest,
    ))
  ) {
    return `${name}: стойността „${show(m[2] ?? '')}“ е извън позволения обхват.`;
  }
  if (
    (m =
      /^'(.*)' is not a valid value of the (?:local )?(?:atomic|union|list) type(?: '([^']+)')?/.exec(
        rest,
      ))
  ) {
    const type = local(m[2] ?? '');
    const what = /date/i.test(type)
      ? 'дата'
      : /decimal|monetary|quantity|integer/i.test(type)
        ? 'число'
        : 'стойност';
    return `${name}: „${show(m[1] ?? '')}“ не е валидна ${what}.`;
  }
  if (/^No matching global declaration available for the validation root/.test(rest)) {
    return 'Основният елемент на файла не е AuditFile от пространството на НАП.';
  }
  return `${name ? `${name}: ` : ''}несъответствие със схемата (${show(rest)}).`;
}
