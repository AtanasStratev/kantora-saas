/**
 * Employees and contracts (docs/phase7-plan.md step 2, ADR-0044). Pure validation of what
 * the payroll specialist types; the database repeats the structural checks.
 *
 * - ЕГН / ЛНЧ: only the format (10 digits). The check-digit rule is not yet in
 *   `docs/legal/` (same approach as the ЕИК, ADR-0014); the date of birth is typed
 *   separately because the pension contributions depend on it (КСО, чл. 6, ал. 1).
 * - Hours per day: 1 to 8, the normal length of the working day (КТ, чл. 136, ал. 3).
 * - Wages and civil-contract sums: positive, up to 2 decimals (`parseAmount`).
 */
import Decimal from 'decimal.js';
import { parseAmount, type IsoDate, type ParseResult } from './input-format';

export type PersonIdKind = 'egn' | 'lnch';
export const PERSON_ID_LABEL: Record<PersonIdKind, string> = { egn: 'ЕГН', lnch: 'ЛНЧ' };

export function parsePersonId(kind: PersonIdKind, text: string): ParseResult<string> {
  const v = text.replace(/\s/g, '');
  if (!/^[0-9]{10}$/.test(v)) {
    return { ok: false, error: `${PERSON_ID_LABEL[kind]} е от 10 цифри.` };
  }
  return { ok: true, value: v };
}

/** A real calendar date "YYYY-MM-DD". */
export function isIsoDate(v: string): v is IsoDate {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
}

export function parseBirthDate(v: string, today: IsoDate): ParseResult<IsoDate> {
  if (!isIsoDate(v)) return { ok: false, error: 'Въведете дата на раждане.' };
  if (v < '1900-01-01' || v > today) {
    return { ok: false, error: 'Датата на раждане е извън допустимото.' };
  }
  return { ok: true, value: v };
}

/** A wage or contract sum: positive, at most 2 decimals. */
export function parseWage(text: string): ParseResult<string> {
  const a = parseAmount(text);
  if (!a.ok) return a;
  if (!new Decimal(a.value).gt(0)) return { ok: false, error: 'Сумата трябва да е положителна.' };
  return { ok: true, value: new Decimal(a.value).toFixed(2) };
}

export function parseHoursPerDay(text: string): ParseResult<number> {
  const n = Number(text.trim());
  if (!Number.isInteger(n) || n < 1 || n > 8) {
    return { ok: false, error: 'Работното време е от 1 до 8 часа на ден (КТ, чл. 136).' };
  }
  return { ok: true, value: n };
}

/** The position code by the national classification of occupations (НКПД): digits only. */
/**
 * The seniority supplement agreed in the contract, in per cent of the base salary (НСОРЗ,
 * чл. 12, ал. 1 и 7). Its minimum is set by the Council of Ministers (ал. 6); that act is
 * not in docs/legal yet, so only the range is checked (ADR-0046).
 */
export function parseSeniorityPercent(text: string): ParseResult<string> {
  const t = text.trim().replace(',', '.');
  if (t === '') return { ok: true, value: '0.00' };
  if (!/^\d{1,3}(\.\d{1,2})?$/.test(t) || Number(t) > 100) {
    return { ok: false, error: 'Класът е процент от 0 до 100 с до 2 знака.' };
  }
  return { ok: true, value: new Decimal(t).toFixed(2) };
}

export function parsePositionCode(text: string): ParseResult<string> {
  const v = text.trim();
  if (!/^[0-9]{4,8}$/.test(v)) return { ok: false, error: 'Кодът по НКПД е от 4 до 8 цифри.' };
  return { ok: true, value: v };
}

export type ContractDates = {
  signedOn: string;
  startDate: string;
  endDate: string | null;
};

export function checkContractDates(d: ContractDates): string | null {
  if (!isIsoDate(d.signedOn)) return 'Въведете дата на сключване.';
  if (!isIsoDate(d.startDate)) return 'Въведете начална дата.';
  if (d.endDate !== null && !isIsoDate(d.endDate)) return 'Крайната дата е невалидна.';
  if (d.startDate < '2000-01-01' || d.signedOn < '2000-01-01') return 'Датата е твърде стара.';
  if (d.endDate !== null && d.endDate < d.startDate) {
    return 'Крайната дата е преди началната.';
  }
  return null;
}

export type TermVersion = { validFrom: IsoDate };

/** The version in force on a date: the latest `validFrom` not after it. */
export function termOn<T extends TermVersion>(terms: readonly T[], day: IsoDate): T | null {
  let best: T | null = null;
  for (const t of terms) {
    if (t.validFrom <= day && (best === null || t.validFrom > best.validFrom)) best = t;
  }
  return best;
}

/** Shows only the last 4 digits of an ЕГН/ЛНЧ in lists. */
export const maskPersonId = (v: string) => `••••••${v.slice(-4)}`;
