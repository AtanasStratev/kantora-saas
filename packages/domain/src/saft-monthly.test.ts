import { describe, expect, it } from 'vitest';
import { saftReadiness } from './saft-mapping';
import {
  clip,
  glAccountXml,
  headerXml,
  invoiceXml,
  isSaftCashAccount,
  ownershipXml,
  partyXml,
  paymentXml,
  placeholderInvoiceXml,
  placeholderPaymentXml,
  placeholderTransactionXml,
  saftMonthlyFileName,
  saftPartySide,
  taxTableXml,
  transactionXml,
  xmlText,
  type SaftHeaderInput,
} from './saft-monthly';

const strip = (s: string) => s.replace(/nsSAFT:/g, '');

describe('text', () => {
  it('escapes XML and drops control characters', () => {
    expect(xmlText('A & B <C> "D"\u0001')).toBe('A &amp; B &lt;C&gt; &quot;D&quot;');
  });
  it('clips by characters after collapsing spaces', () => {
    expect(clip('  Едно   две  ', 70)).toBe('Едно две');
    expect(clip('абвгд', 3)).toBe('абв');
    expect(clip(null, 5)).toBe('');
  });
  it('names the monthly file ЕИК_MM_YYYY.xml (Приложение № 3, I.2)', () => {
    expect(saftMonthlyFileName('999900001', 2026, 11)).toBe('999900001_11_2026.xml');
  });
});

describe('header', () => {
  const h: SaftHeaderInput = {
    version: '1.0.3',
    created: '2026-12-25',
    software: { company: 'Кантора', id: 'Кантора', version: '0.1.0' },
    company: {
      eik: '999900001',
      name: 'Демо & Ко ООД',
      vatNumber: 'BG999900001',
      address: { street: 'ул. Първа', number: '1', city: 'София', region: 'BG-22', country: 'BG' },
      contact: { firstName: 'Мария', lastName: 'Петрова', phone: '0888000000', email: 'm@x.bg' },
      ibans: ['BG00TEST00000000000001'],
    },
    ownership: {
      groupStatus: '5',
      parentNameBg: null,
      parentEikBg: null,
      parentNameForeign: null,
      parentNameForeignLatin: null,
      parentCountry: null,
    },
    from: '2026-11-01',
    to: '2026-11-30',
    kind: 'M',
  };
  it('keeps the XSD order and the monthly markers', () => {
    const x = strip(headerXml(h));
    const order = [
      'AuditFileVersion>1.0.3',
      'AuditFileCountry>BG',
      'AuditFileRegion>BG-22',
      'AuditFileDateCreated>2026-12-25',
      'SoftwareCompanyName',
      'Company><RegistrationNumber>999900001',
      'Name>Демо &amp; Ко ООД',
      'City>София',
      'FirstName>Мария',
      'TaxRegistrationNumber>BG999900001',
      'IBANNumber>BG00TEST00000000000001',
      'Ownership><IsPartOfGroup>5',
      'DefaultCurrencyCode>EUR',
      'SelectionStartDate>2026-11-01',
      'HeaderComment>M',
      'TaxAccountingBasis>A',
    ];
    let at = -1;
    for (const o of order) {
      const i = x.indexOf(o);
      expect(i, o).toBeGreaterThan(at);
      at = i;
    }
  });
  it('fills the ultimate parent with "00" unless the company is part of a group', () => {
    expect(strip(ownershipXml(h.ownership))).toBe(
      '<Ownership><IsPartOfGroup>5</IsPartOfGroup><UltimateOwnerNameCyrillicBG>00</UltimateOwnerNameCyrillicBG><UltimateOwnerUICBG>00</UltimateOwnerUICBG><UltimateOwnerNameCyrillicForeign>00</UltimateOwnerNameCyrillicForeign><UltimateOwnerNameLatinForeign>00</UltimateOwnerNameLatinForeign><CountryForeign>00</CountryForeign></Ownership>',
    );
    const foreign = strip(
      ownershipXml({
        ...h.ownership,
        groupStatus: '4',
        parentNameForeign: 'Майка ГмбХ',
        parentNameForeignLatin: 'Mutter GmbH',
        parentCountry: 'DE',
      }),
    );
    expect(foreign).toContain('<UltimateOwnerNameCyrillicBG>00<');
    expect(foreign).toContain('<UltimateOwnerNameLatinForeign>Mutter GmbH<');
    expect(foreign).toContain('<CountryForeign>DE<');
  });
});

describe('master files', () => {
  it('reports a debit or a credit balance, never both', () => {
    const x = strip(
      glAccountXml({
        saftCode: '411',
        code: '411',
        name: 'Клиенти',
        type: 'Bifunctional',
        opening: '0',
        closing: '-12.5',
      }),
    );
    expect(x).toContain('<OpeningDebitBalance>0.00</OpeningDebitBalance>');
    expect(x).toContain('<ClosingCreditBalance>12.50</ClosingCreditBalance>');
    expect(x).not.toContain('ClosingDebitBalance');
  });
  it('sorts counterparties into customers and suppliers by account, then by the file', () => {
    expect(saftPartySide('411', false)).toBe('customer');
    expect(saftPartySide('401', true)).toBe('supplier');
    expect(saftPartySide('498', true)).toBe('customer');
    expect(saftPartySide('159', false)).toBe('supplier');
  });
  it('writes a foreign name in NameLatin and a related party with its start date', () => {
    const x = strip(
      partyXml(
        'supplier',
        {
          partyId: '11DE999999999',
          name: 'Muster GmbH',
          eik: null,
          vatNumber: 'DE999999999',
          street: '',
          city: 'Berlin',
          country: 'DE',
          relatedParty: true,
          saftCode: '401',
          opening: '0',
          closing: '-100',
        },
        '2026-11-01',
      ),
    );
    expect(x).toContain('<NameLatin>Muster GmbH</NameLatin>');
    expect(x).toContain('<RelatedParty>Y</RelatedParty><RelatedPartyStartDate>2026-11-01<');
    expect(x).toContain('<SupplierID>11DE999999999</SupplierID><AccountID>401</AccountID>');
  });
  it('gives a numeric NRA rate as a percentage and leaves "Н/П" out', () => {
    const x = strip(
      taxTableXml([
        { taxType: '100', taxTypeName: 'ДДС', code: '100211', name: '20 %', rate: '0.2' },
        { taxType: '100', taxTypeName: 'ДДС', code: '100219', name: 'освободени', rate: 'Н/П' },
        { taxType: '000', taxTypeName: 'Неприложимо', code: '000000', name: '', rate: null },
      ]),
    );
    expect(x.indexOf('<TaxType>000<')).toBeLessThan(x.indexOf('<TaxType>100<'));
    expect(x).toContain(
      '<TaxCode>100211</TaxCode><Description>20 %</Description><TaxPercentage>20<',
    );
    expect(x).toContain('<TaxCode>100219</TaxCode><Description>освободени</Description><Country>');
  });
});

describe('entries and documents', () => {
  it('writes a ledger line in another currency with the document amount', () => {
    const x = strip(
      transactionXml({
        id: '15',
        period: 11,
        year: 2026,
        date: '2026-11-05',
        systemDate: '2026-11-06',
        postingDate: '2026-11-05',
        description: 'Плащане',
        customerId: '0',
        supplierId: '10999900002',
        lines: [
          {
            recordId: '1',
            saftCode: '401',
            accountCode: '401',
            documentNumber: '77',
            customerId: '0',
            supplierId: '10999900002',
            description: '',
            side: 'D',
            amount: '195.58',
            currency: 'USD',
            currencyAmount: '210',
          },
        ],
      }),
    );
    expect(x).toContain(
      '<DebitAmount><Amount>195.58</Amount><CurrencyCode>USD</CurrencyCode><CurrencyAmount>210.00</CurrencyAmount></DebitAmount>',
    );
    expect(x).toContain('<Description>Плащане</Description><DebitAmount>');
    expect(x).toContain('<TaxType>000</TaxType><TaxCode>000000</TaxCode>');
  });
  it('marks credit note lines C and sums the totals per tax code', () => {
    const x = strip(
      invoiceXml({
        number: '0000000012',
        direction: 'sale',
        kind: 'credit_note',
        sign: -1,
        party: { id: '10999900002', name: 'Клиент', street: '', city: 'Варна', country: 'BG' },
        saftCode: '411',
        period: 11,
        year: 2026,
        issueDate: '2026-11-10',
        taxPointDate: '2026-11-10',
        postingDate: '2026-11-10',
        transactionId: '20',
        lines: [
          {
            lineNo: 1,
            saftCode: '703',
            description: 'Услуга',
            net: '100',
            vat: '20',
            taxCode: '100211',
            ratePercent: '20',
          },
          {
            lineNo: 2,
            saftCode: '703',
            description: '',
            net: '50',
            vat: '10',
            taxCode: '100211',
            ratePercent: '20',
          },
        ],
      }),
    );
    expect(x).toContain('<InvoiceType>03</InvoiceType>');
    expect(x.match(/<DebitCreditIndicator>C</g)).toHaveLength(2);
    expect(x).toContain(
      '<TaxInformationTotals><TaxType>100</TaxType><TaxCode>100211</TaxCode><TaxPercentage>20</TaxPercentage><TaxBase>150.00</TaxBase>',
    );
    expect(x).toContain('<NetTotal>150.00</NetTotal><GrossTotal>180.00</GrossTotal>');
    expect(x).toContain('<Description>Ред 2</Description>');
  });
  it('tells cash from bank by the NRA code', () => {
    expect(isSaftCashAccount('501')).toBe(true);
    expect(isSaftCashAccount('503')).toBe(false);
    const x = strip(
      paymentXml({
        ref: '7',
        period: 11,
        year: 2026,
        transactionId: '7',
        date: '2026-11-03',
        method: '01',
        description: 'РКО',
        lines: [
          {
            lineNo: 1,
            saftCode: '501',
            documentNumber: null,
            customerId: '0',
            supplierId: '10999900002',
            description: '',
            indicator: 'C',
            amount: '10',
          },
        ],
      }),
    );
    expect(x).toContain('<PaymentMethod>01</PaymentMethod>');
    expect(x).not.toContain('SourceDocumentID');
    expect(x).toContain('<DebitCreditIndicator>C</DebitCreditIndicator><PaymentLineAmount>');
  });
  it('has the QA IV.2.6 placeholders for empty sections', () => {
    expect(strip(placeholderPaymentXml())).toContain(
      '<PaymentRefNo>0</PaymentRefNo><Period>0</Period><PeriodYear>0</PeriodYear>',
    );
    expect(strip(placeholderTransactionXml(11, 2026))).toContain(
      '<TransactionDate>1900-01-01</TransactionDate>',
    );
    expect(strip(placeholderInvoiceXml('purchase'))).toContain(
      '<SupplierInfo><SupplierID>0</SupplierID>',
    );
  });
});

describe('readiness for the file', () => {
  const base = {
    version: '1.0.3',
    companyEik: '999900001',
    nraAccounts: new Set(['411']),
    accounts: [
      {
        id: 'a',
        code: '411',
        name: 'Клиенти',
        isPostable: true,
        isActive: true,
        saftCode: '411',
        saftType: 'Bifunctional' as const,
      },
    ],
    counterparties: [],
  };
  it('requires the header data and a bank account', () => {
    const codes = saftReadiness({ ...base, hasProfile: false, bankAccounts: 0 }).map((i) => i.code);
    expect(codes).toEqual(['company_profile', 'company_bank']);
  });
  it('requires the city of every counterparty in the file', () => {
    const issues = saftReadiness({
      ...base,
      hasProfile: true,
      bankAccounts: 1,
      counterparties: [
        {
          id: 'p',
          name: 'Клиент ООД',
          eik: '999900002',
          vatNumber: null,
          country: 'BG',
          address: 'ул. Втора 2',
          city: null,
        },
      ],
    });
    expect(issues.map((i) => [i.code, i.severity])).toEqual([['party_no_city', 'error']]);
  });
});
