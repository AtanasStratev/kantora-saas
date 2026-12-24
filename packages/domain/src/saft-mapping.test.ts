import { describe, expect, it } from 'vitest';
import {
  SAFT_VAT_TAX_CODE,
  saftPartyId,
  saftReadiness,
  suggestSaftAccount,
  suggestSaftAccountType,
  type SaftReadinessInput,
} from './saft-mapping';
import { PURCHASE_TREATMENTS, SALE_TREATMENTS } from './vat-ledger';

const NRA = new Set(['101', '401', '411', '4531', '4532', '503', '60201', '60202', '60212', '603']);

describe('suggestSaftAccount', () => {
  it('takes the longest NRA code the own number starts with', () => {
    expect(suggestSaftAccount('411', NRA)).toEqual({ kind: 'match', code: '411' });
    expect(suggestSaftAccount('4111', NRA)).toEqual({ kind: 'match', code: '411' });
    expect(suggestSaftAccount('4532', NRA)).toEqual({ kind: 'match', code: '4532' });
    expect(suggestSaftAccount('453201', NRA)).toEqual({ kind: 'match', code: '4532' });
    expect(suggestSaftAccount('411-12', NRA)).toEqual({ kind: 'match', code: '411' });
    expect(suggestSaftAccount('60201/1', NRA)).toEqual({ kind: 'match', code: '60201' });
  });

  it('asks to choose when the NRA splits the account further (602)', () => {
    expect(suggestSaftAccount('602', NRA)).toEqual({
      kind: 'choose',
      options: ['60201', '60202', '60212'],
    });
    expect(suggestSaftAccount('60', NRA)).toEqual({
      kind: 'choose',
      options: ['60201', '60202', '60212', '603'],
    });
  });

  it('gives nothing when no NRA code fits', () => {
    expect(suggestSaftAccount('999', NRA)).toEqual({ kind: 'none' });
    expect(suggestSaftAccount('A1', NRA)).toEqual({ kind: 'none' });
  });
});

describe('suggestSaftAccountType', () => {
  it('follows the section of the nomenclature', () => {
    expect(suggestSaftAccountType('Раздел 1: Сметки за капитал и заеми')).toBe('Passive');
    expect(suggestSaftAccountType('Раздел 2: Сметки за дълготрайни активи')).toBe('Active');
    expect(suggestSaftAccountType('Раздел 4: Сметки за разчети')).toBe('Bifunctional');
    expect(suggestSaftAccountType('Раздел 6: Сметки за разходи')).toBe('Active');
    expect(suggestSaftAccountType('Раздел 7: Сметки за приходи')).toBe('Passive');
    expect(suggestSaftAccountType(null)).toBe('Bifunctional');
  });
});

describe('SAFT_VAT_TAX_CODE', () => {
  it('covers every treatment the ledgers know, with six-digit VAT codes', () => {
    for (const t of [...SALE_TREATMENTS, ...PURCHASE_TREATMENTS]) {
      expect(SAFT_VAT_TAX_CODE[t]).toMatch(/^100[0-9]{3}$/);
    }
    expect(new Set(Object.values(SAFT_VAT_TAX_CODE)).size).toBe(
      Object.keys(SAFT_VAT_TAX_CODE).length,
    );
  });
});

describe('saftPartyId', () => {
  const id = '0b4f2c1e-1111-4222-8333-944455556666';
  it('uses the ЕИК for Bulgarian operators', () => {
    expect(saftPartyId({ id, eik: '999900001', vatNumber: 'BG999900001', country: 'BG' })).toEqual({
      kind: '10',
      value: '10999900001',
    });
  });
  it('uses the VAT number with 11 inside the EU and 12 outside', () => {
    expect(saftPartyId({ id, eik: null, vatNumber: 'EL999999999', country: 'GR' }).value).toBe(
      '11EL999999999',
    );
    expect(saftPartyId({ id, eik: null, vatNumber: 'GB999999999', country: 'GB' }).value).toBe(
      '12GB999999999',
    );
  });
  it('falls back to the own code (15) without identifiers', () => {
    expect(saftPartyId({ id, eik: null, vatNumber: null, country: 'BG' })).toEqual({
      kind: '15',
      value: '150B4F2C1E111142228333944455556666',
    });
  });
});

describe('saftReadiness', () => {
  const base: SaftReadinessInput = {
    version: '1.0.3',
    companyEik: '999900001',
    nraAccounts: NRA,
    accounts: [
      {
        id: 'a',
        code: '411',
        name: 'Клиенти',
        isPostable: true,
        isActive: true,
        saftCode: '411',
        saftType: 'Bifunctional',
      },
    ],
    counterparties: [],
  };

  it('is empty when everything is mapped', () => {
    expect(saftReadiness(base)).toEqual([]);
  });

  it('reports a missing version, ЕИК, code and type', () => {
    const issues = saftReadiness({
      ...base,
      version: null,
      companyEik: null,
      accounts: [
        {
          id: 'a',
          code: '602',
          name: 'Външни услуги',
          isPostable: true,
          isActive: true,
          saftCode: null,
          saftType: null,
        },
        {
          id: 'b',
          code: '60',
          name: 'Разходи',
          isPostable: false,
          isActive: true,
          saftCode: null,
          saftType: null,
        },
        {
          id: 'c',
          code: '699',
          name: 'Стара',
          isPostable: true,
          isActive: false,
          saftCode: null,
          saftType: null,
        },
      ],
    });
    expect(issues.map((i) => [i.severity, i.code])).toEqual([
      ['error', 'no_version'],
      ['error', 'company_eik'],
      ['error', 'account_code_missing'],
      ['error', 'account_type_missing'],
      ['warning', 'account_code_missing'],
      ['warning', 'account_type_missing'],
    ]);
  });

  it('rejects a code that is not in the version (602 is not a code)', () => {
    const issues = saftReadiness({
      ...base,
      accounts: [{ ...base.accounts[0]!, code: '602', saftCode: '602' }],
    });
    expect(issues).toEqual([
      expect.objectContaining({ severity: 'error', code: 'account_code_unknown' }),
    ]);
  });

  it('warns about counterparties without identifier or address', () => {
    const issues = saftReadiness({
      ...base,
      counterparties: [
        { id: 'p', name: 'Иван Петров', eik: null, vatNumber: null, country: 'BG', address: '' },
      ],
    });
    expect(issues.map((i) => i.code)).toEqual(['party_no_id', 'party_no_address']);
    expect(issues.every((i) => i.severity === 'warning')).toBe(true);
  });
});
