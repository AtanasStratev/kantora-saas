import { describe, expect, it } from 'vitest';
import { auditFields, auditRef, auditTime, auditValue, isAuditSecret } from './audit';

const none = () => null;

describe('the audit log in words (ADR-0065)', () => {
  it('never shows encrypted fields, their indexes or token hashes', () => {
    for (const f of ['egn_enc', 'iban_index', 'counterparty_iban_enc', 'token_hash', 'data_enc']) {
      expect(isAuditSecret(f)).toBe(true);
      expect(auditValue(f, '\\xdeadbeef', none)).toBe('защитена стойност');
    }
    expect(isAuditSecret('iban_last4')).toBe(false);
  });
  it('names references, also when the record cannot be found', () => {
    expect(auditRef('account_id')).toBe('account');
    expect(auditRef('labor_expense_id')).toBe('account');
    expect(auditRef('bank_account_id')).toBe('bank_account');
    expect(auditRef('amount')).toBeNull();
    const id = '0f8fad5b-d9cb-469f-a165-70867728950e';
    expect(auditValue('account_id', id, (r) => (r === 'account' ? '401 Доставчици' : null))).toBe(
      '401 Доставчици',
    );
    expect(auditValue('counterparty_id', id, none)).toBe('запис 0f8fad5b');
  });
  it('writes values the Bulgarian way', () => {
    expect(auditValue('is_active', false, none)).toBe('не');
    expect(auditValue('entry_date', '2026-12-05', none)).toBe('05.12.2026');
    expect(auditValue('role', 'payroll', none)).toBe('ТРЗ');
    expect(auditValue('side', 'C', none)).toBe('кредит');
    expect(auditValue('mapping', { a: 1 }, none)).toBe('подробни данни');
    expect(auditValue('name', null, none)).toBe('—');
  });
  it('shows Sofia time in winter and in summer', () => {
    expect(auditTime(new Date('2026-12-27T22:30:00Z'))).toContain('28.12.2026');
    expect(auditTime(new Date('2026-12-27T22:30:00Z'))).toContain('00:30:00');
    expect(auditTime(new Date('2026-07-01T10:00:00Z'))).toContain('13:00:00');
  });
  it('leaves out technical and empty fields', () => {
    expect(
      auditFields(null, { id: 'x', office_id: 'y', name: 'А', eik: null, created_at: 'z' }),
    ).toEqual(['name']);
  });
});
