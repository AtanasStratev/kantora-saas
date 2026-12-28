import { describe, expect, it } from 'vitest';
import { subscriptionLabel, subscriptionNotice } from './subscription';

const base = { status: 'active', until: '2027-01-31', readOnlyFrom: '2027-02-15' } as const;

describe('subscription in words', () => {
  it('names each state', () => {
    expect(subscriptionLabel({ ...base, state: 'ok' })).toBe('Платен');
    expect(subscriptionLabel({ ...base, status: 'trial', state: 'ok' })).toBe('Пробен');
    expect(subscriptionLabel({ ...base, state: 'grace' })).toBe(
      'Изтекъл, само за четене от 15.02.2027',
    );
    expect(subscriptionLabel({ ...base, state: 'read_only' })).toBe('Изтекъл, само за четене');
    expect(subscriptionLabel({ ...base, status: 'suspended', state: 'read_only' })).toBe(
      'Спрян, само за четене',
    );
  });

  it('reminds only the owner before the end, everyone after it', () => {
    const at = (state: 'ok' | 'grace' | 'read_only', daysLeft: number | null, owner: boolean) =>
      subscriptionNotice({ ...base, state, daysLeft }, owner);
    expect(at('ok', 15, true)).toBeNull();
    expect(at('ok', null, true)).toBeNull();
    expect(at('ok', 14, true)?.strong).toContain('31.01.2027');
    expect(at('ok', 14, false)).toBeNull();
    expect(at('grace', -1, false)?.text).toContain('15.02.2027');
    expect(at('read_only', -15, false)?.strong).toBe('Кантората е само за четене.');
    expect(
      subscriptionNotice({ ...base, status: 'suspended', state: 'read_only', daysLeft: 9 }, true)
        ?.text,
    ).toContain('спрян');
  });
});
