import { expect, test } from '@playwright/test';
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { request } from 'node:http';
import pg from 'pg';
import { newIdentity, registerOwner, signIn } from '../e2e/helpers';

if (existsSync('.env')) process.loadEnvFile('.env');
const ORIGIN = { Origin: 'http://localhost:3100' };

/** What only the production settings can show about the protection (ADR-0071). */
test('content policy, cookies, address of the visitor, closed addresses, limits', async ({
  page,
  context,
}) => {
  const url = new URL(process.env.DATABASE_URL ?? '');
  url.pathname = '/kantora_prod_check';
  const db = new pg.Client({ connectionString: url.toString() });
  await db.connect();
  const blocked: string[] = [];
  page.on('console', (m) => {
    if (/Content Security Policy|violates/i.test(m.text())) blocked.push(m.text());
  });
  page.on('pageerror', (e) => blocked.push(e.message));
  try {
    const owner = await registerOwner(page, 'Кантора Защита');

    // --- Every page has a policy with its own number, and nothing of ours is stopped by it.
    const nonces = new Set<string>();
    for (const path of [
      '/',
      '/companies',
      '/team',
      '/account',
      '/audit',
      '/audit/sign-ins',
      '/data',
      '/няма',
    ]) {
      const res = await page.goto(path);
      const policy = res?.headers()['content-security-policy'] ?? '';
      const nonce = /script-src 'self' 'nonce-([^']+)' 'strict-dynamic';/.exec(policy)?.[1] ?? '';
      expect(nonce, path).not.toBe('');
      nonces.add(nonce);
      expect(policy).not.toContain('unsafe-eval');
      expect(policy).toContain("frame-ancestors 'none'");
      expect(res?.headers()['cache-control'], path).toContain('no-store');
      const html = (await res?.text()) ?? '';
      const scripts = html.match(/<script\b[^>]*>/g) ?? [];
      expect(scripts.length).toBeGreaterThan(0);
      expect(
        scripts.filter((s) => !s.includes(`nonce="${nonce}"`)),
        path,
      ).toEqual([]);
    }
    expect(nonces.size).toBe(8);
    // The panel does not exist here, even for an operator (ADR-0072).
    expect((await page.goto('/panel'))?.status()).toBe(404);
    await page.goto('/');
    expect(blocked).toEqual([]);
    // A script put into the page does not run.
    await page.goto('/');
    const ran = await page.evaluate(async () => {
      const s = document.createElement('div');
      s.innerHTML = '<img src="x" onerror="window.__bad = true">';
      document.body.append(s);
      await new Promise((r) => setTimeout(r, 500));
      return '__bad' in window;
    });
    expect(ran).toBe(false);
    expect(blocked.splice(0)).toHaveLength(1); // Said by the browser about the script above.

    // --- Cookies.
    const cookies = await context.cookies();
    expect(cookies.length).toBeGreaterThan(0);
    for (const c of cookies) {
      expect(c.name).toMatch(/^__Host-kantora/);
      expect(c).toMatchObject({ secure: true, path: '/', sameSite: 'Lax' });
      if (!c.name.endsWith('-theme')) expect(c.httpOnly, c.name).toBe(true);
    }

    // --- Addresses of the library that no screen uses.
    const api = page.request;
    for (const path of [
      'two-factor/disable',
      'two-factor/get-totp-uri',
      'two-factor/generate-backup-codes',
      'revoke-session',
      'update-user',
      'change-email',
      'delete-user',
      'verify-password',
    ]) {
      const r = await api.post(`/api/auth/${path}`, {
        headers: ORIGIN,
        data: { password: owner.password },
      });
      expect(r.status(), path).toBe(404);
    }
    for (const path of ['get-session', 'list-sessions', 'error', 'ok']) {
      expect((await api.get(`/api/auth/${path}`)).status(), path).toBe(404);
    }
    expect((await api.get('/api/dev/pwned/range/00000')).status()).toBe(404);

    // TRACE must not send the request back with its cookies.
    const trace = await new Promise<string>((resolve, reject) => {
      const headers = { Cookie: 'probe=trace-me-back' };
      request({ port: 3100, method: 'TRACE', path: '/login', headers }, (r) => {
        let body = '';
        r.on('data', (d: Buffer) => (body += d.toString()));
        r.on('end', () => resolve(body));
      })
        .on('error', reject)
        .end();
    });
    expect(trace).not.toContain('trace-me-back');

    // --- A download started by another site.
    const foreign = await api.get('/data-export?id=x', {
      headers: { 'Sec-Fetch-Site': 'cross-site' },
    });
    expect(foreign.status()).toBe(403);

    // --- The address of the visitor cannot be written by the visitor; also in the audit log.
    const visitor = await page.context().browser()?.newContext();
    if (!visitor) throw new Error('No browser');
    const wrong = (email: string) =>
      visitor.request.post('http://localhost:3100/api/auth/sign-in/email', {
        headers: {
          ...ORIGIN,
          'X-Forwarded-For': '203.0.113.9',
          'X-Kantora-Client-Ip': '203.0.113.9',
        },
        data: { email, password: `Wrong-${randomBytes(6).toString('hex')}` },
      });
    expect((await wrong(owner.email)).status()).toBe(401);
    const last = await db.query<{ ip: string; kind: string }>(
      `SELECT host(ip) AS ip, kind FROM auth.event ORDER BY id DESC LIMIT 1`,
    );
    expect(last.rows[0]?.kind).toBe('password_wrong');
    expect(['127.0.0.1', '::1']).toContain(last.rows[0]?.ip);
    const audit = await db.query<{ ip: string }>(
      `SELECT DISTINCT host(ip) AS ip FROM app.audit_log WHERE user_id IS NOT NULL`,
    );
    expect(audit.rows.length).toBeGreaterThan(0);
    for (const r of audit.rows) expect(['127.0.0.1', '::1']).toContain(r.ip);

    // --- Five wrong passwords stop this account, and nobody else behind the same address.
    for (let i = 0; i < 4; i++) expect((await wrong(owner.email)).status()).toBe(401);
    const sixth = await wrong(owner.email);
    expect(sixth.status()).toBe(429);
    expect(((await sixth.json()) as { code: string }).code).toBe('TOO_MANY_WRONG_PASSWORDS');
    // The watch of the server counts these lines (ADR-0077).
    expect(readFileSync('test-results-prod/server.log', 'utf8')).toMatch(
      /"event":"sign-in\.stopped",.*"code":"TOO_MANY_WRONG_PASSWORDS"/,
    );
    expect((await wrong(newIdentity('nobody').email)).status()).toBe(401);
    await visitor.close();
    await db.query('DELETE FROM auth.attempt');
    await context.clearCookies();
    await signIn(page, owner);
    await expect(page.locator('header')).toContainText('Кантора Защита');
    expect(blocked).toEqual([]);
  } finally {
    await db.end();
  }
});
