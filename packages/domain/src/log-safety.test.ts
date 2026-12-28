import { describe, expect, it } from 'vitest';
import { describeError, redactText, safePath } from './log-safety';

// Fictitious: no one's ЕГН, IBAN or name.
const EGN = '9998123456';
const IBAN = 'BG11TEST99991234567890';
const SECRETS = [EGN, IBAN, 'Иванка', 'Тестова', '2345.67', 'ivanka@example.test'];
const clean = (s: unknown) => {
  const text = JSON.stringify(s);
  for (const v of SECRETS) expect(text).not.toContain(v);
};

describe('describeError', () => {
  it('keeps the code and the names of a database error, never its values', () => {
    const err = Object.assign(
      new Error(`duplicate key: Иванка Тестова ${EGN}\n    at x (/a/${EGN}:1:1)`),
      {
        name: 'error',
        code: '23505',
        schema: 'app',
        table: 'employee',
        constraint: 'employee_identifier_key',
        detail: `Failing row contains (${EGN}, ${IBAN}, 2345.67).`,
        where: `PL/pgSQL ${EGN}`,
      },
    );
    const d = describeError(err);
    clean(d);
    expect(d).toMatchObject({
      error: 'error',
      code: '23505',
      table: 'employee',
      constraint: 'employee_identifier_key',
    });
    expect(d.trace).toMatch(/log-safety\.test\.ts:\d+:\d+/);
  });

  it('does not trust the name, the code or the cause', () => {
    const err = Object.assign(new Error('x', { cause: new Error(EGN) }), {
      name: `Иванка ${EGN}`,
      code: `${EGN} x`,
    });
    const d = describeError(err);
    clean(d);
    expect(d).toMatchObject({ error: 'Error', cause: 'Error' });
  });

  it('says only the type of a thrown value that is not an error', () => {
    expect(describeError(EGN)).toEqual({ error: 'string' });
    expect(describeError(null)).toEqual({ error: 'object' });
  });
});

describe('redactText', () => {
  it.each([
    `Failed for ${EGN}`,
    `Failed for 99 98 12 34 56`,
    `User Иванка Тестова not found`,
    `Mail to ivanka@example.test refused`,
    `Transfer ${IBAN}`,
    `Transfer BG11 TEST 9999 1234 5678 90`,
    `Net pay 2345.67 and 2 345,67`,
    `Key (egn)=(${EGN}) already exists`,
    `Ready\n${EGN}`,
    `Open http://localhost/invite/abc?egn=${EGN}`,
  ])('hides the values in: %s', (s) => {
    const r = redactText(s);
    clean(r);
    expect(r).not.toMatch(/\d{3}/);
    expect(r).not.toContain('99 98');
    expect(r).not.toContain('345,67');
  });

  it('keeps the words of the library', () => {
    expect(redactText('[Better Auth]: Invalid password')).toBe('[Better Auth]: Invalid password');
    expect(
      redactText(
        '\u001b[2m2026-12-28T10:10:43.806Z\u001b[0m \u001b[31mERROR\u001b[0m INTERNAL_SERVER_ERROR',
      ),
    ).toBe('ERROR INTERNAL_SERVER_ERROR');
  });
});

describe('safePath', () => {
  it.each([
    ['/payroll/employees?q=9998123456', '/payroll/employees'],
    [
      '/journal/0b1f6a3e-1111-4222-8333-444455556666',
      '/journal/0b1f6a3e-1111-4222-8333-444455556666',
    ],
    ['/invite/Zk3-abcDEF_0123456789', '/invite/*'],
    ['/reset-password/abcdefghijklmnopqrstuvwx', '/reset-password/*'],
    ['/x/9998123456', '/x/*'],
    ['/%D0%98%D0%B2%D0%B0%D0%BD', '/*'],
    ['/', '/'],
  ])('%s → %s', (from, to) => expect(safePath(from)).toBe(to));
});
