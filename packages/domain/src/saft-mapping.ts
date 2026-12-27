/**
 * Mapping the company's data to the NRA SAF-T codes (phase 8 step 3, ADR-0055). Pure.
 * Sources: docs/legal/saf-t/SAF-T_BG_Structure_Definition_V_1.0.3.xlsx (sheets
 * "2. MasterFiles", NRA_Nom_Accounts, TAX-IMP) and BG_SAFT_Schema_V_1.0.3.xsd.
 */
import type { VatDirection } from './vat';
import type { VatTreatment } from './vat-ledger';
import type { VatChargeBasis } from './vat-protocol';
import { VIES_COUNTRIES } from './vies-check';

/** XSD BG_SAFT_Schema_V_1.0.3, element AccountType: the enumeration. */
export const SAFT_ACCOUNT_TYPES = ['Active', 'Passive', 'Bifunctional'] as const;
export type SaftAccountType = (typeof SAFT_ACCOUNT_TYPES)[number];
export const SAFT_ACCOUNT_TYPE_LABEL: Record<SaftAccountType, string> = {
  Active: 'Активна',
  Passive: 'Пасивна',
  Bifunctional: 'Активно-пасивна',
};

/** XSD SAFAccountType: [1-9][0-9]{2,4}. */
export const SAFT_ACCOUNT_CODE = /^[1-9][0-9]{2,4}$/;

export type SaftAccountSuggestion =
  { kind: 'match'; code: string } | { kind: 'choose'; options: string[] } | { kind: 'none' };

/**
 * A suggestion from the start of the company's own account number: the longest NRA code
 * the number starts with ("4111" → 411, "60201-1" → 60201). If the number is shorter than
 * the NRA codes under it ("602" → 60201…60212), the accountant chooses. This only reads
 * the numbers: a chart numbered differently from the national one (the NRA sample maps
 * its own 1110 to 101) gets a wrong or no suggestion, so every suggestion is shown for
 * review before it is saved.
 */
export function suggestSaftAccount(
  ownCode: string,
  nraCodes: ReadonlySet<string>,
): SaftAccountSuggestion {
  const digits = /^[0-9]+/.exec(ownCode)?.[0] ?? '';
  if (digits.length < 3) {
    const options = digits ? [...nraCodes].filter((c) => c.startsWith(digits)).sort() : [];
    return options.length ? { kind: 'choose', options } : { kind: 'none' };
  }
  for (let n = Math.min(digits.length, 5); n >= 3; n--) {
    const head = digits.slice(0, n);
    if (nraCodes.has(head)) return { kind: 'match', code: head };
  }
  const options = [...nraCodes].filter((c) => c.startsWith(digits)).sort();
  return options.length ? { kind: 'choose', options } : { kind: 'none' };
}

/**
 * A suggested account type from the section of the NRA nomenclature ("Раздел 4: Сметки за
 * разчети"). The nomenclature itself gives no type; this follows the national chart's
 * sections (capital and revenue: passive; assets, cash and expenses: active; settlements
 * and off-balance: both). The accountant confirms or changes it; the NRA sample file
 * reports every account as Bifunctional.
 */
export function suggestSaftAccountType(section: string | null | undefined): SaftAccountType {
  const n = /Раздел\s+([0-9])/i.exec(section ?? '')?.[1];
  switch (n) {
    case '1':
    case '7':
      return 'Passive';
    case '2':
    case '3':
    case '5':
    case '6':
      return 'Active';
    default:
      return 'Bifunctional';
  }
}

/**
 * The TAX-IMP code of each VAT ledger treatment (ADR-0019). Each row matches the text of
 * the code in the NRA sheet and the ledger column of ППЗДДС приложение № 12:
 * 100211 "Данъчна основа на облагаемите доставки със ставка 20 %" (кл. 11),
 * 100213 "ДО на облагаемите доставки със ставка 9 %" (кл. 13),
 * 100214 "ДО на доставките със ставка 0 % по глава трета от ЗДДС" (кл. 14),
 * 100215 "ДО на ВОД на стоки" (кл. 15), 100216 "Доставки по чл. 140, 146, 173, ал. 1 и 4"
 * (кл. 16), 100217 услуги по чл. 21, ал. 2 (кл. 17), 100218 доставки по чл. 69, ал. 2
 * (кл. 18), 100219 "ДО на освободени доставки и освободените ВОП" (кл. 19),
 * 100225 "ДО на доставки като посредник в тристранни операции" (кл. 25);
 * 100330/100331/100332 получени доставки без право / с право на пълен / на частичен данъчен
 * кредит (кл. 30/31/32), 100344 "ДО при придобиване на стоки от посредник в тристранна
 * операция" (кл. 44). The integration test checks every code against the loaded version.
 */
export const SAFT_VAT_TAX_CODE: Record<VatTreatment, string> = {
  domestic_20: '100211',
  domestic_9: '100213',
  zero_ch3: '100214',
  zero_icd: '100215',
  zero_140_146_173: '100216',
  services_21_2: '100217',
  supply_69_2: '100218',
  exempt: '100219',
  triangular_sale: '100225',
  no_credit: '100330',
  full_credit: '100331',
  partial_credit: '100332',
  triangular_purchase: '100344',
};

/**
 * The code of a protocol by чл. 117 in SalesInvoices: the self-charged base by its ground, as
 * the names of the nomenclature say (100212 "ВОП", 100220 "ВОП със ставка 9%", 100226 "по
 * чл. 82, ал. 2 - 6", 100227/100228 "при получени доставки по чл. 163а", 100219 "освободените
 * ВОП"). There is no code of its own for ВОП at 0 %: 100212 (open question, ADR-0064).
 */
const CHARGE_TAX_CODE: Record<VatChargeBasis, string> = {
  acquisition: '100212',
  foreign_supplier: '100226',
  annex2_part1: '100227',
  annex2_part2: '100228',
  acquisition_exempt: '100219',
};
export function saftVatTaxCode(l: {
  book: VatDirection;
  treatment: VatTreatment;
  basis: VatChargeBasis | null;
  rateKey: string | null;
}): string {
  if (l.book === 'purchase' || !l.basis) return SAFT_VAT_TAX_CODE[l.treatment];
  if (l.basis === 'acquisition' && l.rateKey === 'vat_rate_reduced_9') return '100220';
  return CHARGE_TAX_CODE[l.basis];
}

export type SaftPartyIdKind = '10' | '11' | '12' | '15';

/**
 * CustomerID / SupplierID (MF.C.3, MF.S.3): a two-digit type and the identifier.
 * 10 + ЕИК for a Bulgarian operator; 11 + VAT number for another EU member state (VIES);
 * 12 + VAT number for a country outside the EU; 15 + the company's own code for the
 * counterparty otherwise. Type 13 (ЕГН) is not used: counterparties' ЕГН is not stored
 * (CLAUDE.md, rule 7). Type 14 and 16 are not issued by the program.
 */
export function saftPartyId(p: {
  id: string;
  eik: string | null;
  vatNumber: string | null;
  country: string;
}): { kind: SaftPartyIdKind; value: string } {
  if (p.country === 'BG' && p.eik) return { kind: '10', value: `10${p.eik}` };
  if (p.vatNumber && !p.vatNumber.startsWith('BG')) {
    const prefix = p.vatNumber.slice(0, 2);
    const eu = (VIES_COUNTRIES as readonly string[]).includes(prefix);
    return eu
      ? { kind: '11', value: `11${p.vatNumber}` }
      : { kind: '12', value: `12${p.vatNumber}` };
  }
  if (p.eik) return { kind: '10', value: `10${p.eik}` };
  return { kind: '15', value: `15${p.id.replace(/-/g, '').toUpperCase()}` };
}

export type SaftIssue = {
  severity: 'error' | 'warning';
  code: string;
  message: string;
  /** Where to fix it, if there is a screen for it. */
  href?: string;
};

export type SaftReadinessInput = {
  version: string | null;
  companyEik: string | null;
  /**
   * The header data the books do not hold (ADR-0057): address, contact and group status.
   * Undefined skips the check (callers that only look at the chart).
   */
  hasProfile?: boolean;
  /** Active bank accounts of the company (Header/Company/BankAccount is mandatory). */
  bankAccounts?: number;
  /** Codes of kind "account" in the version in force. */
  nraAccounts: ReadonlySet<string>;
  accounts: {
    id: string;
    code: string;
    name: string;
    isPostable: boolean;
    isActive: boolean;
    saftCode: string | null;
    saftType: SaftAccountType | null;
  }[];
  /** Counterparties on posted lines of the period. */
  counterparties: {
    id: string;
    name: string;
    eik: string | null;
    vatNumber: string | null;
    country: string;
    address: string;
    city?: string | null;
  }[];
};

/**
 * What is still missing before a SAF-T file can be generated. Errors block the file;
 * warnings do not (the file is valid, but the data is poorer than it could be).
 */
export function saftReadiness(i: SaftReadinessInput): SaftIssue[] {
  const out: SaftIssue[] = [];
  if (!i.version) {
    out.push({
      severity: 'error',
      code: 'no_version',
      message: 'За този период няма заредена версия на номенклатурите на НАП.',
    });
  }
  if (!i.companyEik) {
    out.push({
      severity: 'error',
      code: 'company_eik',
      message: 'Фирмата няма ЕИК (RegistrationNumber в заглавната част).',
      href: '/companies',
    });
  }
  if (i.hasProfile === false) {
    out.push({
      severity: 'error',
      code: 'company_profile',
      message:
        'Липсват адресът, лицето за контакт или групата на фирмата (заглавната част на файла).',
      href: '/saft#company',
    });
  }
  if (i.bankAccounts === 0) {
    out.push({
      severity: 'error',
      code: 'company_bank',
      message: 'Фирмата няма активна банкова сметка (задължителна в заглавната част).',
      href: '/bank',
    });
  }
  const accounts = i.accounts.filter((a) => a.isActive);
  if (accounts.length === 0) {
    out.push({
      severity: 'error',
      code: 'no_accounts',
      message: 'Сметкопланът е празен.',
      href: '/accounts',
    });
  }
  const fix = '/accounts/saft';
  for (const a of accounts) {
    const label = `Сметка ${a.code} ${a.name}`;
    if (!a.saftCode) {
      out.push({
        severity: a.isPostable ? 'error' : 'warning',
        code: 'account_code_missing',
        message: `${label}: няма код по номенклатурата на НАП.`,
        href: fix,
      });
    } else if (i.version && !i.nraAccounts.has(a.saftCode)) {
      out.push({
        severity: 'error',
        code: 'account_code_unknown',
        message: `${label}: кодът ${a.saftCode} го няма в номенклатурата на НАП, версия ${i.version}.`,
        href: fix,
      });
    }
    if (!a.saftType) {
      out.push({
        severity: a.isPostable ? 'error' : 'warning',
        code: 'account_type_missing',
        message: `${label}: не е посочено дали е активна, пасивна или активно-пасивна.`,
        href: fix,
      });
    }
  }
  for (const c of i.counterparties) {
    const id = saftPartyId(c);
    if (id.kind === '15') {
      out.push({
        severity: 'warning',
        code: 'party_no_id',
        message: `Контрагент ${c.name}: няма ЕИК или ДДС номер, ще се подаде с вътрешен код (тип 15).`,
        href: `/counterparties/${c.id}`,
      });
    }
    if (c.city !== undefined && !c.city?.trim()) {
      // S.AD.5: City is mandatory in every address of the file.
      out.push({
        severity: 'error',
        code: 'party_no_city',
        message: `Контрагент ${c.name}: няма населено място (задължително в SAF-T).`,
        href: `/counterparties/${c.id}`,
      });
    } else if (!c.address.trim()) {
      out.push({
        severity: 'warning',
        code: 'party_no_address',
        message: `Контрагент ${c.name}: няма адрес (улица и номер).`,
        href: `/counterparties/${c.id}`,
      });
    }
  }
  return out;
}
