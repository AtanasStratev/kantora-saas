import { BlockList, isIP } from 'node:net';

/**
 * The address of the visitor (risk Т11, ADR-0071). `X-Forwarded-For` can be written by anyone, so
 * it is read only when the connection itself comes from a proxy of ours, and then from the right:
 * the first address that is not a proxy of ours is the visitor.
 */
export type TrustedProxies = { list: BlockList; empty: boolean };

/** "10.0.0.0/24, 192.0.2.10"; a wrong entry stops the start instead of being skipped. */
export function parseTrustedProxies(value: string): TrustedProxies {
  const list = new BlockList();
  const entries = value
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  for (const entry of entries) {
    const [address = '', prefix, ...rest] = entry.split('/');
    const version = isIP(address);
    const max = version === 6 ? 128 : 32;
    const bits = prefix === undefined ? max : /^\d{1,3}$/.test(prefix) ? Number(prefix) : -1;
    // A range of everything would trust every visitor.
    if (!version || rest.length || bits < 1 || bits > max) {
      throw new Error('TRUSTED_PROXIES must be a list of IP addresses or ranges.');
    }
    list.addSubnet(address, bits, version === 6 ? 'ipv6' : 'ipv4');
  }
  return { list, empty: entries.length === 0 };
}

/** "::ffff:192.0.2.1" is an IPv4 address seen through an IPv6 socket. */
const plain = (ip: string) => ip.trim().replace(/^::ffff:(?=\d+\.\d+\.\d+\.\d+$)/i, '');

export function clientIp(
  peer: string | undefined,
  forwarded: string | string[] | undefined,
  proxies: TrustedProxies,
): string | null {
  const trusted = (ip: string) => proxies.list.check(ip, isIP(ip) === 6 ? 'ipv6' : 'ipv4');
  let ip = plain(peer ?? '');
  if (!isIP(ip)) return null;
  if (proxies.empty) return ip;
  const chain = (Array.isArray(forwarded) ? forwarded.join(',') : (forwarded ?? '')).split(',');
  while (trusted(ip)) {
    const next = plain(chain.pop() ?? '');
    if (!isIP(next)) return ip;
    ip = next;
  }
  return ip;
}

/**
 * What counts as one visitor for a limit: an IPv4 address, or the /64 network of an IPv6 one,
 * where a single person has billions of addresses to change between.
 */
export function ipGroup(ip: string): string {
  if (isIP(ip) !== 6) return ip;
  const [head = '', tail] = ip.toLowerCase().split('::');
  const groups = head ? head.split(':') : [];
  if (tail !== undefined) {
    const rest = tail ? tail.split(':') : [];
    while (groups.length + rest.length < 8) groups.push('0');
    groups.push(...rest);
  }
  return `${groups
    .slice(0, 4)
    .map((g) => g.replace(/^0+(?=.)/, ''))
    .join(':')}::/64`;
}
