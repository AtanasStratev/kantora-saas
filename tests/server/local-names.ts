import dns from 'node:dns';

/** Browsers send every `*.localhost` to this computer; Node.js asks the system, which may not. */
const real = dns.promises.lookup;
const patched = (host: string, ...rest: unknown[]): unknown =>
  Reflect.apply(real, dns.promises, [host.endsWith('.localhost') ? '127.0.0.1' : host, ...rest]);
Object.assign(dns.promises, { lookup: patched });
const realCallback = dns.lookup;
Object.assign(dns, {
  lookup: (host: string, ...rest: unknown[]): unknown =>
    Reflect.apply(realCallback, dns, [host.endsWith('.localhost') ? '127.0.0.1' : host, ...rest]),
});
