/**
 * The SAF-T monthly file (phase 8 step 5, ADR-0057): the header data and its isolation, the
 * readiness gate, and the file reconciled with the trial balance and the VAT ledgers.
 * The purchase uses a FICTITIOUS test rate (10 %), created for the test and removed
 * afterwards; the sales use the standard rate from legal_parameter. Set SAFT_OUT to a path to keep the generated file (for the XSD check).
 */
import { randomBytes, randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import Decimal from 'decimal.js';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createBankAccount } from './bank-accounts';
import { parseFieldKeys } from './field-crypto';
import { trialBalance } from './reports';
import { checkSaftFile, checkSaftXml } from './saft-check';
import { setAccountSaft } from './saft-mapping';
import {
  saftCompanyProfile,
  saveSaftCompanyProfile,
  setCounterpartySaft,
  writeSaftMonthly,
  type SaftCompanyProfile,
} from './saft-monthly';
import { withTenant, withUser, type TenantContext } from './tenant';
import { postVatDocument, saveCompanyVatNumber, saveVatSettings, vatLedger } from './vat';

const admin = new pg.Pool({ connectionString: process.env.DATABASE_URL });
const app = new pg.Pool({ connectionString: process.env.APP_DATABASE_URL });
const key = () => randomBytes(32).toString('base64');
const keys = parseFieldKeys(`v1:${key()}`, 'v1', key());
const RATE = `vat_rate_test_${randomBytes(4).toString('hex')}`;
const YEAR = new Date().getFullYear();
const M = 12;
const day = (m: number, d: number) =>
  `${YEAR}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
// A fictitious IBAN with valid check digits (ISO 13616 rule), as in bank.int.test.ts.
const iban = (bban: string) => {
  let r = 0;
  for (const ch of `${bban}BG00`) {
    const n = ch >= 'A' ? String(ch.charCodeAt(0) - 55) : ch;
    for (const d of n) r = (r * 10 + Number(d)) % 97;
  }
  return `BG${String(98 - r).padStart(2, '0')}${bban}`;
};
const IBAN = iban('TEST00000000000001');
const EIK = `9999${String(Date.now()).slice(-5)}`;

type Ctx = TenantContext & { companyId: string };
let owner: Ctx;
let other: Ctx;
const acc: Record<string, string> = {};
const cp: Record<'supplier' | 'customer', string> = { supplier: '', customer: '' };
let periods: Record<number, string> = {};

const PROFILE: SaftCompanyProfile = {
  street: 'ул. Тестова',
  number: '1',
  city: 'София',
  postalCode: '1000',
  region: 'BG-22',
  contactFirstName: 'Мария',
  contactLastName: 'Тестова',
  contactPhone: '0888000000',
  contactEmail: 'test@test.local',
  groupStatus: '5',
  parentNameBg: null,
  parentEikBg: null,
  parentNameForeign: null,
  parentNameForeignLatin: null,
  parentCountry: null,
};

async function company(name: string): Promise<Ctx> {
  const userId = randomUUID();
  await admin.query(
    'INSERT INTO auth."user" (id, name, email, "emailVerified") VALUES ($1, $2, $3, true)',
    [userId, 'Т', `${userId}@test.local`],
  );
  const officeId = await withUser(
    app,
    userId,
    async (c) =>
      (await c.query<{ id: string }>(`SELECT app.register_office($1) AS id`, [name])).rows[0]!.id,
  );
  const companyId = await withTenant(
    app,
    { userId, officeId },
    async (c) =>
      (await c.query<{ id: string }>(`SELECT app.create_company($1) AS id`, [name])).rows[0]!.id,
  );
  return { userId, officeId, companyId };
}

type L = {
  code: string;
  side: 'D' | 'C';
  amount: string;
  cp?: string;
  doc?: string;
  cur?: [string, string];
};
async function entry(month: number, d: number, description: string, lines: L[]) {
  return withTenant(app, owner, async (c) => {
    const id = (
      await c.query<{ id: string }>(
        `INSERT INTO app.journal_entry (office_id, company_id, period_id, entry_date, description, created_by)
         VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
        [owner.officeId, owner.companyId, periods[month], day(month, d), description, owner.userId],
      )
    ).rows[0]!.id;
    let n = 0;
    for (const l of lines) {
      await c.query(
        `INSERT INTO app.journal_line (office_id, company_id, entry_id, line_no, account_id, side, amount,
                                       counterparty_id, document_number, document_date,
                                       doc_currency, doc_amount, fx_rate)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
        [
          owner.officeId,
          owner.companyId,
          id,
          ++n,
          acc[l.code],
          l.side,
          l.amount,
          l.cp ?? null,
          l.doc ?? null,
          l.doc ? day(month, d) : null,
          l.cur?.[0] ?? null,
          l.cur?.[1] ?? null,
          l.cur ? new Decimal(l.amount).div(l.cur[1]).toFixed(10) : null,
        ],
      );
    }
    await c.query(`UPDATE app.journal_entry SET status = 'posted' WHERE id = $1`, [id]);
    return id;
  });
}

async function file(month = M) {
  let xml = '';
  const r = await withTenant(app, owner, (c) =>
    writeSaftMonthly(c, {
      year: YEAR,
      month,
      keys,
      companyId: owner.companyId,
      software: { company: 'Кантора', id: 'Кантора', version: 'test' },
      write: (s) => {
        xml += s;
      },
    }),
  );
  return { r, xml };
}

const tag = (xml: string, path: string) => {
  const m = new RegExp(`<nsSAFT:${path}>([^<]*)</nsSAFT:${path}>`).exec(xml);
  return m?.[1];
};
const section = (xml: string, name: string) => {
  const a = xml.indexOf(`<nsSAFT:${name}>`);
  const b = xml.indexOf(`</nsSAFT:${name}>`);
  return a < 0 || b < 0 ? '' : xml.slice(a, b);
};
const count = (xml: string, name: string) =>
  (xml.match(new RegExp(`<nsSAFT:${name}>`, 'g')) ?? []).length;

beforeAll(async () => {
  const c = await admin.connect();
  try {
    await c.query('BEGIN');
    await c.query(`SELECT set_config('app.system_actor', 'test-saft', true)`);
    await c.query(
      `INSERT INTO app.legal_parameter (key, value_numeric, valid_from, valid_to, source_url, source_ref, verified_at)
       VALUES ($1, 10, $2, $3, 'https://test.invalid', 'ТЕСТ: измислена ставка', CURRENT_DATE)`,
      [RATE, day(1, 1), day(12, 31)],
    );
    await c.query('COMMIT');
  } finally {
    c.release();
  }
  owner = await company('SAF-T месечен');
  other = await company('Чужда фирма');
  await withTenant(app, owner, async (c) => {
    await c.query(`UPDATE app.company SET eik = $2 WHERE id = $1`, [owner.companyId, EIK]);
    for (const [code, saft, type, needs] of [
      ['101', '101', 'Passive', false],
      ['401', '401', 'Bifunctional', true],
      ['411', '411', 'Bifunctional', true],
      ['4531', '4531', 'Bifunctional', false],
      ['4532', '4532', 'Bifunctional', false],
      ['501', '501', 'Active', false],
      ['503', '503', 'Active', false],
      ['601', '60101', 'Active', false],
      ['703', '703', 'Passive', false],
    ] as const) {
      acc[code] = (
        await c.query<{ id: string }>(
          `INSERT INTO app.account (office_id, company_id, code, name, needs_counterparty, needs_document)
           VALUES ($1, $2, $3, $4, $5, $5) RETURNING id`,
          [owner.officeId, owner.companyId, code, `Сметка ${code}`, needs],
        )
      ).rows[0]!.id;
      await setAccountSaft(c, acc[code]!, saft, type);
    }
    for (const [k, name, eik] of [
      ['supplier', 'Доставчик ООД', '999900021'],
      ['customer', 'Клиент & Син ЕООД', '999900022'],
    ] as const) {
      cp[k] = (
        await c.query<{ id: string }>(
          `INSERT INTO app.counterparty (office_id, company_id, name, eik, vat_number, address)
           VALUES ($1, $2, $3, $4, $5, 'ул. Друга 2') RETURNING id`,
          [owner.officeId, owner.companyId, name, eik, `BG${eik}`],
        )
      ).rows[0]!.id;
    }
    periods = Object.fromEntries(
      (await c.query<{ id: string; month: number }>('SELECT id, month FROM app.period')).rows.map(
        (p) => [p.month, p.id],
      ),
    );
  });
  await saveCompanyVatNumber(app, owner, `BG${EIK}`);
  await saveVatSettings(app, owner, {
    inputVatAccountId: acc['4531']!,
    outputVatAccountId: acc['4532']!,
    supplierAccountId: acc['401']!,
    customerAccountId: acc['411']!,
  });

  // November: capital paid into the bank (the opening balances of December).
  await entry(11, 10, 'Внасяне на капитал', [
    { code: '503', side: 'D', amount: '1000.00' },
    { code: '101', side: 'C', amount: '1000.00' },
  ]);
  // December: a purchase, a sale, a credit note on it, a bank payment, a cash receipt.
  const line = (
    code: string,
    net: string,
    vat: string,
    treatment: 'full_credit' | 'domestic_20',
  ) => ({
    accountId: acc[code]!,
    description: code === '601' ? 'Материали' : 'Услуга',
    net,
    treatment,
    rateKey: (treatment === 'domestic_20' ? 'vat_rate_standard' : RATE) as string | null,
    vat,
  });
  let saleId: string | null = null;
  for (const d of [
    {
      direction: 'purchase' as const,
      kind: 'invoice' as const,
      number: '0000000101',
      counterpartyId: cp.supplier,
      lines: [line('601', '100.00', '10.00', 'full_credit')],
    },
    {
      direction: 'sale' as const,
      kind: 'invoice' as const,
      number: '0000000001',
      counterpartyId: cp.customer,
      lines: [line('703', '200.00', '40.00', 'domestic_20')],
    },
    {
      direction: 'sale' as const,
      kind: 'credit_note' as const,
      number: '0000000002',
      counterpartyId: cp.customer,
      lines: [line('703', '50.00', '10.00', 'domestic_20')],
    },
  ]) {
    const r = await postVatDocument(app, owner, {
      ...d,
      issueDate: day(M, 5),
      taxEventDate: day(M, 5),
      relatedId: d.kind === 'credit_note' ? saleId : null,
    });
    if (!r.ok) throw new Error(r.problems.join(' '));
    if (d.direction === 'sale' && d.kind === 'invoice') saleId = r.documentId;
  }
  await entry(M, 15, 'Плащане на доставчик', [
    { code: '401', side: 'D', amount: '110.00', cp: cp.supplier, doc: '0000000101' },
    { code: '503', side: 'C', amount: '110.00', cur: ['USD', '120.00'] },
  ]);
  await entry(M, 20, 'Получено в брой', [
    { code: '501', side: 'D', amount: '100.00' },
    { code: '411', side: 'C', amount: '100.00', cp: cp.customer, doc: '0000000001' },
  ]);
});

afterAll(async () => {
  const c = await admin.connect();
  try {
    await c.query('BEGIN');
    await c.query(`SELECT set_config('app.system_actor', 'test-saft', true)`);
    await c.query('DELETE FROM app.legal_parameter WHERE key = $1', [RATE]);
    await c.query('COMMIT');
  } finally {
    c.release();
  }
  await Promise.all([admin.end(), app.end()]);
});

describe('SAF-T monthly file', () => {
  it('is refused, with nothing written, until the header data is complete', async () => {
    const { r, xml } = await file();
    expect(xml).toBe('');
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.issues.map((i) => i.code)).toEqual([
      'company_profile',
      'company_bank',
      'party_no_city',
      'party_no_city',
    ]);
  });

  it('the database checks the header data; another company cannot see or change it', async () => {
    await expect(
      withTenant(app, owner, (c) => saveSaftCompanyProfile(c, { ...PROFILE, region: 'BG-99' })),
    ).rejects.toThrow();
    await expect(
      withTenant(app, owner, (c) => saveSaftCompanyProfile(c, { ...PROFILE, groupStatus: '3' })),
    ).rejects.toThrow(/company_saft_profile_parent/);
    await withTenant(app, owner, (c) => saveSaftCompanyProfile(c, PROFILE));
    expect(await withTenant(app, owner, (c) => saftCompanyProfile(c))).toMatchObject({
      city: 'София',
      groupStatus: '5',
    });
    expect(await withTenant(app, other, (c) => saftCompanyProfile(c))).toBeNull();
    const seen = await withTenant(app, other, (c) =>
      c.query('SELECT 1 FROM app.company_saft_profile'),
    );
    expect(seen.rowCount).toBe(0);
    expect(
      await withTenant(app, other, (c) => setCounterpartySaft(c, cp.customer, 'Варна', true)),
    ).toBe(false);
  });

  it('reconciles with the trial balance and the VAT ledgers', async () => {
    const bank = await createBankAccount(app, owner, keys, {
      name: 'Основна',
      bankName: 'Тестова банка',
      iban: IBAN,
      currency: 'EUR',
      accountId: acc['503']!,
    });
    if (!bank.ok) throw new Error(bank.error);
    await withTenant(app, owner, async (c) => {
      await setCounterpartySaft(c, cp.supplier, 'Пловдив', false);
      await setCounterpartySaft(c, cp.customer, 'Варна', true);
    });

    const { r, xml } = await file();
    if (!r.ok) throw new Error(r.issues.map((i) => i.message).join(' '));
    if (process.env.SAFT_OUT) writeFileSync(process.env.SAFT_OUT, xml, 'utf8');
    expect(r.summary.fileName).toBe(`${EIK}_12_${YEAR}.xml`);
    expect(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>')).toBe(true);
    expect(tag(xml, 'HeaderComment')).toBe('M');
    expect(tag(xml, 'IBANNumber')).toBe(IBAN);
    expect(tag(xml, 'SelectionEndDate')).toBe(day(12, 31));

    // General ledger: the month's turnover of the trial balance.
    const tb = await trialBalance(app, owner, periods[M]!, M, M);
    const gl = section(xml, 'GeneralLedgerEntries');
    expect(tag(gl, 'NumberOfEntries')).toBe('5');
    expect(count(gl, 'Transaction')).toBe(5);
    expect(tag(gl, 'TotalDebit')).toBe(new Decimal(tb.totals.td).toFixed(2));
    expect(tag(gl, 'TotalCredit')).toBe(new Decimal(tb.totals.tc).toFixed(2));
    expect(gl).toContain(
      '<nsSAFT:CreditAmount><nsSAFT:Amount>110.00</nsSAFT:Amount><nsSAFT:CurrencyCode>USD</nsSAFT:CurrencyCode><nsSAFT:CurrencyAmount>120.00</nsSAFT:CurrencyAmount>',
    );

    // Accounts: opening and closing balances as in the trial balance.
    const accounts = section(xml, 'GeneralLedgerAccounts');
    const block = (code: string) =>
      accounts
        .split('<nsSAFT:Account>')
        .find((b) => b.includes(`<nsSAFT:TaxpayerAccountID>${code}<`)) ?? '';
    for (const row of tb.rows) {
      const b = block(row.code);
      const open = new Decimal(row.od).minus(row.oc);
      const close = new Decimal(row.cd).minus(row.cc);
      expect(b, row.code).toContain(
        open.isNegative()
          ? `<nsSAFT:OpeningCreditBalance>${open.abs().toFixed(2)}<`
          : `<nsSAFT:OpeningDebitBalance>${open.toFixed(2)}<`,
      );
      expect(b, row.code).toContain(
        close.isNegative()
          ? `<nsSAFT:ClosingCreditBalance>${close.abs().toFixed(2)}<`
          : `<nsSAFT:ClosingDebitBalance>${close.toFixed(2)}<`,
      );
    }
    expect(block('503')).toContain('<nsSAFT:ClosingDebitBalance>890.00<');

    // Customers and suppliers: each on its settlement account, with the related party mark.
    const customers = section(xml, 'Customers');
    expect(count(customers, 'Customer')).toBe(1);
    expect(customers).toContain('<nsSAFT:Name>Клиент &amp; Син ЕООД</nsSAFT:Name>');
    expect(customers).toContain('<nsSAFT:RelatedParty>Y</nsSAFT:RelatedParty>');
    expect(customers).toContain('<nsSAFT:CustomerID>10999900022</nsSAFT:CustomerID>');
    // 240 sale − 60 credit note − 100 paid.
    expect(customers).toContain('<nsSAFT:ClosingDebitBalance>80.00<');
    const suppliers = section(xml, 'Suppliers');
    expect(count(suppliers, 'Supplier')).toBe(1);
    expect(suppliers).toContain('<nsSAFT:City>Пловдив</nsSAFT:City>');
    expect(suppliers).toContain('<nsSAFT:ClosingDebitBalance>0.00<');

    // Invoices: the totals of the VAT ledgers, credit notes as "C".
    const sl = await vatLedger(app, owner, periods[M]!, 'sales');
    const pl = await vatLedger(app, owner, periods[M]!, 'purchases');
    const sales = section(xml, 'SalesInvoices');
    const purchases = section(xml, 'PurchaseInvoices');
    // Debit lines less credit lines = the ledgers' tax bases (02-10 all sales, 03-31 purchases
    // with full credit, the only kind here); the counts are the ledgers' records.
    const net = (x: string) => new Decimal(tag(x, 'TotalDebit')!).minus(tag(x, 'TotalCredit')!);
    expect(net(sales).toFixed(2)).toBe(sl.totals['02-10']);
    expect(net(purchases).toFixed(2)).toBe(pl.totals['03-31']);
    expect(tag(sales, 'NumberOfEntries')).toBe(String(sl.records.length));
    expect(tag(purchases, 'NumberOfEntries')).toBe(String(pl.records.length));
    expect(tag(sales, 'NumberOfEntries')).toBe('2');
    expect(tag(sales, 'TotalDebit')).toBe('200.00');
    expect(tag(sales, 'TotalCredit')).toBe('50.00');
    expect(sales).toContain('<nsSAFT:InvoiceType>03</nsSAFT:InvoiceType>');
    expect(sales).toContain('<nsSAFT:DebitCreditIndicator>C</nsSAFT:DebitCreditIndicator>');
    expect(sales).toContain('<nsSAFT:TaxCode>100211</nsSAFT:TaxCode>');
    expect(sales).toContain('<nsSAFT:AccountID>411</nsSAFT:AccountID>');
    expect(tag(purchases, 'NumberOfEntries')).toBe('1');
    expect(tag(purchases, 'TotalDebit')).toBe('100.00');
    expect(purchases).toContain('<nsSAFT:SupplierID>10999900021</nsSAFT:SupplierID>');
    expect(purchases).toContain('<nsSAFT:GrossTotal>110.00</nsSAFT:GrossTotal>');

    // Payments: the money lines, cash as 01 and bank as 03.
    const payments = section(xml, 'Payments');
    expect(tag(payments, 'NumberOfEntries')).toBe('2');
    expect(tag(payments, 'TotalDebit')).toBe('100.00');
    expect(tag(payments, 'TotalCredit')).toBe('110.00');
    expect(payments).toContain('<nsSAFT:PaymentMethod>01</nsSAFT:PaymentMethod>');
    expect(payments).toContain('<nsSAFT:PaymentMethod>03</nsSAFT:PaymentMethod>');
    expect(payments).toContain('<nsSAFT:SourceDocumentID>0000000101</nsSAFT:SourceDocumentID>');

    // Tax table: the codes used and the "not applicable" pair; products: the placeholder.
    const taxes = section(xml, 'TaxTable');
    expect(taxes).toContain('<nsSAFT:TaxCode>000000</nsSAFT:TaxCode>');
    expect(taxes).toContain('<nsSAFT:TaxCode>100211</nsSAFT:TaxCode>');
    expect(taxes).toContain('<nsSAFT:TaxCode>100331</nsSAFT:TaxCode>');
    expect(section(xml, 'Products')).toContain('<nsSAFT:ProductCode>0</nsSAFT:ProductCode>');
    expect(xml.trimEnd().endsWith('</nsSAFT:AuditFile>')).toBe(true);
  });

  it('a month without documents carries the QA IV.2.6 placeholders', async () => {
    const { r, xml } = await file(11);
    if (!r.ok) throw new Error(r.issues.map((i) => i.message).join(' '));
    if (process.env.SAFT_OUT) writeFileSync(`${process.env.SAFT_OUT}.11.xml`, xml, 'utf8');
    expect(tag(section(xml, 'GeneralLedgerEntries'), 'NumberOfEntries')).toBe('1');
    for (const s of ['SalesInvoices', 'PurchaseInvoices', 'Payments']) {
      // The capital came in through the bank, so November has one payment.
      expect(tag(section(xml, s), 'NumberOfEntries'), s).toBe(s === 'Payments' ? '1' : '0');
    }
    expect(section(xml, 'SalesInvoices')).toContain('<nsSAFT:CustomerID>0</nsSAFT:CustomerID>');
    expect(section(xml, 'Customers')).toContain('<nsSAFT:AccountID>998</nsSAFT:AccountID>');
    expect(section(xml, 'Suppliers')).toContain('<nsSAFT:AccountID>998</nsSAFT:AccountID>');
  });

  it('passes the check in the program; a tampered copy is caught, with links (ADR-0060)', async () => {
    const software = { company: 'Кантора', id: 'Кантора', version: 'test' };
    for (const month of [M, 11]) {
      const r = await withTenant(
        app,
        owner,
        (c) =>
          checkSaftFile(c, {
            kind: 'monthly',
            year: YEAR,
            month,
            keys,
            companyId: owner.companyId,
            software,
          }),
        { snapshot: true },
      );
      if (!r.ok) throw new Error(r.issues.map((i) => i.message).join(' '));
      expect(r.issues, `month ${month}`).toEqual([]);
      expect(r.sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(r.fileName).toBe(`${EIK}_${month}_${YEAR}.xml`);
    }

    const { r, xml } = await file();
    if (!r.ok) throw new Error(r.issues.map((i) => i.message).join(' '));
    const gl = xml.indexOf('<nsSAFT:GeneralLedgerEntries>');
    // Three faults: the entry count, an unknown NRA account on a line, a missing date.
    let bad = xml.slice(0, gl) + xml.slice(gl).replace('>60101<', '>60199<');
    bad = bad.replace(
      /(<nsSAFT:GeneralLedgerEntries><nsSAFT:NumberOfEntries>)(\d+)/,
      (_, open: string, n: string) => `${open}${Number(n) + 1}`,
    );
    const firstTx = bad.indexOf('<nsSAFT:TransactionDate>', gl);
    const end =
      bad.indexOf('</nsSAFT:TransactionDate>', firstTx) + '</nsSAFT:TransactionDate>'.length;
    bad = bad.slice(0, firstTx) + bad.slice(end);
    const found = await withTenant(app, owner, (c) =>
      checkSaftXml(c, { xml: bad, version: r.summary.version, kind: 'M' }),
    );
    const byCode = (code: string) => found.issues.filter((i) => i.code === code);
    expect(byCode('GL.1')[0]?.message).toMatch(
      /^Записи в главната книга: обявени са \d+, а във файла има \d+\.$/,
    );
    const account = byCode('MF.GLA.2')[0];
    expect(account?.message).toBe('Непозната сметка „60199“: няма я в номенклатурата на НАП.');
    expect(account?.href).toBe('/accounts/saft');
    const schema = byCode('XSD');
    expect(schema.length).toBeGreaterThan(0);
    expect(schema[0]?.message).toMatch(/^Запис № \d+: .*„TransactionDate“/);
    expect(schema[0]?.href).toMatch(/^\/journal\/[0-9a-f-]{36}$/);
    // The kind of file is checked too: a monthly file is not an annual one.
    const asAnnual = await withTenant(app, owner, (c) =>
      checkSaftXml(c, { xml, version: r.summary.version, kind: 'A' }),
    );
    expect(asAnnual.issues.map((i) => i.code)).toContain('S.H.11');
  });
});
