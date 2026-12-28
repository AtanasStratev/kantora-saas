import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { breachedPassword } from './breached-password';

const sha1 = createHash('sha1').update('пример-парола-1').digest('hex').toUpperCase();
const reply = (body: string, status = 200) => {
  const seen: string[] = [];
  const f = (async (url: string) => {
    seen.push(url);
    return new Response(body, { status });
  }) as unknown as typeof fetch;
  return { f, seen };
};
const ask = (f: typeof fetch) =>
  breachedPassword('пример-парола-1', { baseUrl: 'https://pwned.test/', fetchImpl: f });

describe('breached passwords', () => {
  it('sends five characters of the hash and nothing else', async () => {
    const { f, seen } = reply(`${'0'.repeat(35)}:4\r\n${sha1.slice(5)}:12\r\n`);
    expect(await ask(f)).toBe(true);
    expect(seen).toEqual([`https://pwned.test/range/${sha1.slice(0, 5)}`]);
  });
  it('a password that is not in the answer, and a padding line', async () => {
    expect(await ask(reply(`${'0'.repeat(35)}:4`).f)).toBe(false);
    expect(await ask(reply(`${sha1.slice(5)}:0`).f)).toBe(false);
  });
  it('no answer is not an answer', async () => {
    expect(await ask(reply('', 503).f)).toBeNull();
    expect(
      await ask((async () => {
        throw new Error('no connection');
      }) as unknown as typeof fetch),
    ).toBeNull();
  });
});
