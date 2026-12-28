// Loaded into the server of the production check only: answers for api.pwnedpasswords.com, which
// the production settings do not let us replace (env.ts). It knows one leaked password.
/* global Request, Response */
import { createHash } from 'node:crypto';

const real = globalThis.fetch;
const sha1 = createHash('sha1').update('tri-sini-chasha-9471').digest('hex').toUpperCase();

globalThis.fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input);
  if (url.hostname !== 'api.pwnedpasswords.com') return real(input, init);
  const prefix = /^\/range\/([0-9A-F]{5})$/.exec(url.pathname)?.[1];
  if (!prefix || url.search || init?.body) return new Response('', { status: 400 });
  return new Response(prefix === sha1.slice(0, 5) ? `${sha1.slice(5)}:42` : `${'0'.repeat(35)}:0`);
};
