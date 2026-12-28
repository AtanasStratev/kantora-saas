import { describe, expect, it } from 'vitest';
import { clientIp, ipGroup, parseTrustedProxies } from './client-ip';

const none = parseTrustedProxies('');
const ours = parseTrustedProxies('10.0.0.0/24, 2001:db8:1::/64');

describe('the address of the visitor', () => {
  it('without a proxy the header is never read', () => {
    expect(clientIp('198.51.100.7', '203.0.113.9', none)).toBe('198.51.100.7');
    expect(clientIp('::ffff:198.51.100.7', '203.0.113.9', none)).toBe('198.51.100.7');
  });
  it('a header sent by someone who is not our proxy is not read', () => {
    expect(clientIp('198.51.100.7', '203.0.113.9', ours)).toBe('198.51.100.7');
  });
  it('behind our proxy: the last address it added, not the ones the visitor wrote', () => {
    expect(clientIp('10.0.0.5', '203.0.113.9', ours)).toBe('203.0.113.9');
    expect(clientIp('10.0.0.5', '1.1.1.1, 203.0.113.9', ours)).toBe('203.0.113.9');
    expect(clientIp('10.0.0.5', '1.1.1.1, 203.0.113.9, 10.0.0.8', ours)).toBe('203.0.113.9');
    expect(clientIp('2001:db8:1::5', '2001:db8:9::1', ours)).toBe('2001:db8:9::1');
  });
  it('for a limit, an IPv6 network is one visitor', () => {
    expect(ipGroup('192.0.2.7')).toBe('192.0.2.7');
    expect(ipGroup('2001:db8:1:2:a:b:c:d')).toBe('2001:db8:1:2::/64');
    expect(ipGroup('2001:0db8:1:2::9')).toBe('2001:db8:1:2::/64');
    expect(ipGroup('2001:db8::9')).toBe('2001:db8:0:0::/64');
    expect(ipGroup('::1')).toBe('0:0:0:0::/64');
  });
  it('nonsense in the header falls back to the proxy, not to the text', () => {
    expect(clientIp('10.0.0.5', '1.1.1.1, <script>', ours)).toBe('10.0.0.5');
    expect(clientIp('10.0.0.5', undefined, ours)).toBe('10.0.0.5');
    expect(clientIp(undefined, '1.1.1.1', ours)).toBeNull();
  });
  it.each(['10.0.0.0/0', '10.0.0.0/33', 'proxy.local', '10.0.0.0/24/1', '10.0.0.0/x'])(
    'refuses the setting %s',
    (v) => {
      expect(() => parseTrustedProxies(v)).toThrow();
    },
  );
});
