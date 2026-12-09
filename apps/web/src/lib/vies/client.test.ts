import { describe, expect, it } from 'vitest';
import { checkVatNumber } from './client';

// Fictitious numbers; the answers imitate the shapes of the VIES OpenAPI description.
const reply = (status: number, body: unknown) =>
  (async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;

describe('checkVatNumber', () => {
  it('sends the country code, the number and the company as requester', async () => {
    let sent: { url: string; body: unknown } | null = null;
    const f = (async (url: string, init: RequestInit) => {
      sent = { url, body: JSON.parse(String(init.body)) };
      return new Response(
        JSON.stringify({
          countryCode: 'DE',
          vatNumber: '000000001',
          valid: true,
          name: 'Kunde GmbH',
          address: '---',
          requestIdentifier: 'WAPI1',
        }),
        { status: 200 },
      );
    }) as unknown as typeof fetch;
    const r = await checkVatNumber('de 000000001', 'BG000000000', {
      baseUrl: 'https://vies.test/',
      fetchImpl: f,
    });
    expect(sent).toEqual({
      url: 'https://vies.test/check-vat-number',
      body: {
        countryCode: 'DE',
        vatNumber: '000000001',
        requesterMemberStateCode: 'BG',
        requesterNumber: '000000000',
      },
    });
    expect(r).toEqual({
      status: 'valid',
      name: 'Kunde GmbH',
      address: null,
      requestDate: null,
      requestIdentifier: 'WAPI1',
    });
  });

  it('an invalid number, a service error, no connection and a timeout are results, not crashes', async () => {
    const base = { baseUrl: 'https://vies.test' };
    expect(
      await checkVatNumber('AT000000002', null, {
        ...base,
        fetchImpl: reply(200, { countryCode: 'AT', vatNumber: '000000002', valid: false }),
      }),
    ).toMatchObject({ status: 'invalid' });
    expect(
      await checkVatNumber('AT000000002', null, {
        ...base,
        fetchImpl: reply(500, {
          actionSucceed: false,
          errorWrappers: [{ error: 'MS_UNAVAILABLE' }],
        }),
      }),
    ).toEqual({
      status: 'error',
      error: 'VIES не отговори за номера (MS_UNAVAILABLE). Опитайте по-късно.',
    });
    const down = (async () => {
      throw new TypeError('fetch failed');
    }) as unknown as typeof fetch;
    expect(await checkVatNumber('AT1234', null, { ...base, fetchImpl: down })).toMatchObject({
      error: 'Няма връзка с VIES. Опитайте по-късно.',
    });
    const slow = ((_u: string, init: RequestInit) =>
      new Promise((_res, rej) =>
        init.signal?.addEventListener('abort', () => rej(init.signal?.reason)),
      )) as unknown as typeof fetch;
    expect(
      await checkVatNumber('AT1234', null, { ...base, fetchImpl: slow, timeoutMs: 20 }),
    ).toMatchObject({
      error: 'VIES не отговори навреме. Опитайте по-късно.',
    });
  });

  it('a number without a member state code is refused before any request', async () => {
    const never = (async () => {
      throw new Error('must not be called');
    }) as unknown as typeof fetch;
    expect(
      await checkVatNumber('US123456', null, { baseUrl: 'x', fetchImpl: never }),
    ).toMatchObject({
      status: 'error',
      error: expect.stringMatching(/код на държава членка/),
    });
    // Greece is EL in VIES, not GR.
    expect(
      await checkVatNumber('GR123456789', null, { baseUrl: 'x', fetchImpl: never }),
    ).toMatchObject({ status: 'error' });
  });
});
