import { describe, expect, it } from 'vitest';
import {
  checkContractDates,
  isIsoDate,
  maskPersonId,
  parseBirthDate,
  parseHoursPerDay,
  parsePersonId,
  parsePositionCode,
  parseWage,
  termOn,
} from './employees';

// All identifiers here are fictitious.
describe('employee input', () => {
  it('person id: 10 digits, spaces ignored', () => {
    expect(parsePersonId('egn', '99 0101 0000')).toEqual({ ok: true, value: '9901010000' });
    expect(parsePersonId('egn', '99010100')).toEqual({ ok: false, error: 'ЕГН е от 10 цифри.' });
    expect(parsePersonId('lnch', '12345678A')).toEqual({
      ok: false,
      error: 'ЛНЧ е от 10 цифри.',
    });
  });

  it('dates: real calendar days only', () => {
    expect(isIsoDate('2026-02-28')).toBe(true);
    expect(isIsoDate('2026-02-29')).toBe(false);
    expect(isIsoDate('2026-2-1')).toBe(false);
    expect(parseBirthDate('1959-12-31', '2026-12-18')).toEqual({ ok: true, value: '1959-12-31' });
    expect(parseBirthDate('2027-01-01', '2026-12-18').ok).toBe(false);
    expect(parseBirthDate('1899-12-31', '2026-12-18').ok).toBe(false);
  });

  it('wage: positive, 2 decimals, as typed by accountants', () => {
    expect(parseWage('1 500,5')).toEqual({ ok: true, value: '1500.50' });
    expect(parseWage('0')).toEqual({ ok: false, error: 'Сумата трябва да е положителна.' });
    expect(parseWage('-10').ok).toBe(false);
    expect(parseWage('10,555').ok).toBe(false);
  });

  it('hours per day: 1 to 8 (КТ, чл. 136, ал. 3)', () => {
    expect(parseHoursPerDay('8')).toEqual({ ok: true, value: 8 });
    expect(parseHoursPerDay('4')).toEqual({ ok: true, value: 4 });
    expect(parseHoursPerDay('9').ok).toBe(false);
    expect(parseHoursPerDay('7.5').ok).toBe(false);
  });

  it('position code: digits', () => {
    expect(parsePositionCode(' 24111001 ')).toEqual({ ok: true, value: '24111001' });
    expect(parsePositionCode('24A1').ok).toBe(false);
  });

  it('contract dates', () => {
    const ok = { signedOn: '2026-01-05', startDate: '2026-01-06', endDate: null };
    expect(checkContractDates(ok)).toBeNull();
    expect(checkContractDates({ ...ok, endDate: '2026-01-05' })).toBe(
      'Крайната дата е преди началната.',
    );
    expect(checkContractDates({ ...ok, startDate: '2026-13-01' })).toBe('Въведете начална дата.');
  });

  it('the terms in force on a day', () => {
    const terms = [
      { validFrom: '2026-01-06', wage: 'a' },
      { validFrom: '2026-07-01', wage: 'b' },
    ];
    expect(termOn(terms, '2026-01-05')).toBeNull();
    expect(termOn(terms, '2026-06-30')?.wage).toBe('a');
    expect(termOn(terms, '2026-07-01')?.wage).toBe('b');
  });

  it('masks the person id in lists', () => {
    expect(maskPersonId('9901010000')).toBe('••••••0000');
  });
});
