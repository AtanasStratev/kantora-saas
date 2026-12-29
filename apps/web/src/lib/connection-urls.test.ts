import { describe, expect, it } from 'vitest';
import { atPublicSite, isPrivateDatabaseUrl, isPrivateMailUrl } from './connection-urls';

describe('addresses the server connects to', () => {
  it('accepts a database only with a checked certificate or on this computer', () => {
    expect(isPrivateDatabaseUrl('postgres://a:b@postgres:5432/k?sslmode=verify-full')).toBe(true);
    expect(isPrivateDatabaseUrl('postgres://a:b@127.0.0.1:5432/k?sslmode=disable')).toBe(true);
    expect(isPrivateDatabaseUrl('postgres://a:b@postgres:5432/k?sslmode=require')).toBe(false);
    expect(isPrivateDatabaseUrl('postgres://a:b@db.example.com/k')).toBe(false);
    expect(isPrivateDatabaseUrl('nonsense')).toBe(false);
  });

  it('accepts mail only encrypted, or inside this server', () => {
    expect(isPrivateMailUrl('smtps://u:p@smtp.example.com:465')).toBe(true);
    expect(isPrivateMailUrl('smtp://mail:1025')).toBe(true);
    expect(isPrivateMailUrl('smtp://127.0.0.1:1025')).toBe(true);
    expect(isPrivateMailUrl('smtp://smtp.example.com:587')).toBe(false);
  });

  it('moves a link to the public site and keeps the rest', () => {
    expect(
      atPublicSite(
        'https://panel.example.com/api/auth/r/abc?callbackURL=%2Fx',
        'https://app.example.com',
      ),
    ).toBe('https://app.example.com/api/auth/r/abc?callbackURL=%2Fx');
  });
});
