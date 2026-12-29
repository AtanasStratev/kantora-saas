import { expect, test } from '@playwright/test';
import { execFileSync, spawnSync } from 'node:child_process';
import { request } from 'node:https';
import { connect } from 'node:tls';
import { latestLink } from '../../scripts/mailpit.mjs';
import {
  enableTwoFactor,
  newIdentity,
  openMailLink,
  registerOwner,
  submitRegistration,
} from '../e2e/helpers';

const APP = 'app.kantora.localhost';
const PANEL = 'panel.kantora.localhost';
const name = (service: string) => `kantora-check-${service}-1`;
const docker = (...args: string[]) => {
  const r = spawnSync('docker', args, { encoding: 'utf8' });
  return { ok: r.status === 0, out: `${r.stdout}${r.stderr}` };
};
const sql = (q: string) =>
  execFileSync(
    'docker',
    ['exec', '-u', 'postgres', name('postgres'), 'psql', '-d', 'kantora', '-Atc', q],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] },
  ).trim();

function ask(
  host: string,
  path: string,
  method = 'GET',
): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    request(
      {
        host: '127.0.0.1',
        port: 8443,
        servername: host,
        rejectUnauthorized: false,
        path,
        method,
        headers: { Host: `${host}:8443`, Cookie: 'probe=trace-me-back' },
      },
      (r) => {
        let body = '';
        r.on('data', (d: Buffer) => (body += d.toString()));
        r.on('end', () => resolve({ status: r.statusCode ?? 0, body }));
      },
    )
      .on('error', reject)
      .end();
  });
}

test('the proxy: encrypted, only our addresses, no TRACE', async () => {
  const plain = await fetch('http://127.0.0.1:8080/login', {
    headers: { Host: APP },
    redirect: 'manual',
  });
  expect(plain.status).toBe(301);
  expect(plain.headers.get('location')).toMatch(/^https:/);
  expect((await ask(APP, '/health')).status).toBe(200);
  expect((await ask(PANEL, '/health')).status).toBe(200);
  expect((await ask('other.localhost', '/health')).status).toBe(404);
  const trace = await ask(APP, '/login', 'TRACE');
  expect(trace.status).toBe(404);
  expect(trace.body).not.toContain('trace-me-back');
  // The accounting is not behind the address of the panel, and the panel is not behind ours.
  for (const path of ['/companies', '/register', '/team', '/export/trial-balance']) {
    expect((await ask(PANEL, path)).body, path).toBe('404 page not found\n');
  }
  const old = await new Promise<string>((resolve) => {
    const s = connect(
      {
        host: '127.0.0.1',
        port: 8443,
        servername: APP,
        rejectUnauthorized: false,
        minVersion: 'TLSv1.1',
        maxVersion: 'TLSv1.1',
        ciphers: 'DEFAULT@SECLEVEL=0',
      },
      () => {
        s.destroy();
        resolve('accepted');
      },
    );
    s.on('error', (e: NodeJS.ErrnoException) => resolve(e.code ?? 'error'));
  });
  expect(old).toContain('PROTOCOL_VERSION');
});

test('the containers: ordinary users, no secrets in sight, no way out', () => {
  for (const s of ['web', 'panel', 'worker']) {
    const c = JSON.parse(docker('inspect', name(s)).out) as [
      {
        Config: { Env: string[]; User: string };
        HostConfig: { ReadonlyRootfs: boolean; CapDrop: string[] };
      },
    ];
    expect(c[0].Config.User, s).toBe('node');
    expect(c[0].HostConfig.ReadonlyRootfs, s).toBe(true);
    expect(c[0].HostConfig.CapDrop, s).toEqual(['ALL']);
    expect(c[0].Config.Env.join(' '), s).not.toMatch(/SECRET|PASSWORD|_KEY|postgres:\/\//);
  }
  // Each has only its own secrets.
  const files = (s: string) => docker('exec', name(s), 'ls', '/run/kantora').out;
  expect(files('worker').trim().split(/\s+/)).toEqual(['WORKER_DATABASE_URL', 'ca.crt']);
  expect(files('web')).not.toContain('PANEL');
  // The worker has no road to the internet.
  const out = docker(
    'exec',
    name('worker'),
    'node',
    '-e',
    `
    const s = require('node:net').connect(443, '1.1.1.1');
    s.setTimeout(4000, () => process.exit(3)); s.on('error', () => process.exit(3)); s.on('connect', () => process.exit(0));`,
  );
  expect(out.ok).toBe(false);
  // Nothing but the proxy is reachable from outside.
  for (const s of ['web', 'panel', 'worker', 'postgres'])
    expect(docker('port', name(s)).out.trim(), s).toBe('');
});

test('the database: only encrypted, own roles, a log without data', () => {
  const plain = docker(
    'exec',
    name('postgres'),
    'psql',
    'host=postgres user=kantora_app dbname=kantora sslmode=disable password=x',
    '-c',
    'SELECT 1',
  );
  expect(plain.ok).toBe(false);
  expect(plain.out).toContain('no encryption');
  expect(
    sql(
      `SELECT bool_and(ssl) AND count(*) > 3 FROM pg_stat_ssl s JOIN pg_stat_activity a USING (pid) WHERE a.usename LIKE 'kantora_%'`,
    ),
  ).toBe('t');
  expect(
    sql(
      `SELECT string_agg(rolname, ' ' ORDER BY rolname) FROM pg_roles WHERE rolcanlogin AND (rolsuper OR rolbypassrls)`,
    ),
  ).toBe('kantora_owner postgres');
  expect(
    sql(
      `SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname IN ('app', 'auth') AND pg_get_userbyid(c.relowner) <> 'kantora_owner'`,
    ),
  ).toBe('0');
  // An error that quotes a row: the log says what failed, not with which values.
  const secret = '9998019999';
  docker(
    'exec',
    '-u',
    'postgres',
    name('postgres'),
    'psql',
    '-d',
    'kantora',
    '-c',
    `CREATE TEMP TABLE t (egn text PRIMARY KEY); INSERT INTO t VALUES ('${secret}'), ('${secret}')`,
  );
  const log = docker('logs', name('postgres')).out;
  expect(log).toContain('duplicate key value');
  expect(log).not.toContain(secret);
  expect(docker('logs', name('proxy')).out).not.toContain('trace-me-back');
});

test('the panel at its own address; its letters lead to the public site', async ({
  page,
  browser,
}) => {
  const officeName = `Сървър ${Date.now()}`;
  const owner = await registerOwner(page, officeName);
  expect((await page.goto('/panel'))?.status()).toBe(404);
  // A page asks for itself, not for every link on it: the limit is for a whole office.
  let asked = 0;
  const count = (r: { url(): string }) => {
    if (!r.url().includes('/_next/static/')) asked++;
  };
  page.on('request', count);
  await page.goto('/companies', { waitUntil: 'networkidle' });
  page.off('request', count);
  expect(asked).toBeLessThan(5);
  // The address written by the visitor is not believed; the one from the proxy is.
  await page.request.post('/api/auth/sign-in/email', {
    headers: { Origin: `https://${APP}:8443`, 'X-Forwarded-For': '203.0.113.9' },
    data: { email: owner.email, password: 'Wrong-password-1' },
  });
  expect(
    sql(`SELECT host(ip) FROM auth.event WHERE kind = 'password_wrong' ORDER BY id DESC LIMIT 1`),
  ).toBe('172.30.10.128');

  const who = newIdentity('operator');
  const ours = await browser.newContext({
    baseURL: `https://${APP}:8443`,
    ignoreHTTPSErrors: true,
  });
  const us = await ours.newPage();
  const after = await submitRegistration(us, 'Няма', who);
  await openMailLink(us, who.email, 'Потвърдете имейла', after);
  const secret = await enableTwoFactor(us, who.password);
  await expect(us.getByLabel('Име на кантората')).toBeVisible();
  await ours.close();
  const added = docker(
    'run',
    '--rm',
    '--network',
    'kantora-check_data',
    '-v',
    'kantora-check_tools_secrets:/run/kantora:ro',
    'kantora/tools:check',
    'scripts/panel-operator.mjs',
    'add',
    who.email,
  );
  expect(added.out).toContain('Done.');

  const context = await browser.newContext({
    baseURL: `https://${PANEL}:8443`,
    ignoreHTTPSErrors: true,
  });
  const panel = await context.newPage();
  await panel.goto('/');
  await panel.getByLabel('Имейл').fill(who.email);
  await panel.getByLabel('Парола').fill(who.password);
  await panel.keyboard.press('Enter');
  const { freshCode } = await import('../e2e/helpers');
  await panel.getByLabel('Код от приложението').fill(await freshCode(secret));
  await panel.keyboard.press('Enter');
  await expect(panel).toHaveURL(/\/panel$/);
  await panel.getByLabel('Име').fill(officeName);
  await panel.keyboard.press('Enter');
  await panel.getByRole('link', { name: officeName }).press('Enter');
  const reset = panel.getByRole('region', { name: /Собственик без телефон/ });
  await reset.getByLabel('Имейл, с който влиза').fill(owner.email);
  await reset.getByLabel('Как е проверена самоличността').fill('Проба');
  await reset.getByRole('button', { name: 'Нулирай защитата…' }).press('Enter');
  const at = Date.now() - 1000;
  await panel.getByRole('dialog').getByLabel('Вашата парола').fill(who.password);
  await panel.getByRole('dialog').getByLabel('Вашата парола').press('Enter');
  await expect(reset.getByRole('status')).toContainText('връзката за нова парола е изпратена');
  const link = await latestLink(owner.email, 'Смяна на парола', { after: at });
  expect(new URL(link).host).toBe(`${APP}:8443`);
  await page.goto(link);
  await expect(page.getByLabel('Нова парола', { exact: true })).toBeVisible();
  await context.close();
});

test('Enter before the page is alive: nothing in the address, nothing lost', async ({
  browser,
  baseURL,
}) => {
  const open = async (javaScriptEnabled: boolean) => {
    const c = await browser.newContext({
      ...(baseURL ? { baseURL } : {}),
      ignoreHTTPSErrors: true,
      javaScriptEnabled,
    });
    return c.newPage();
  };
  // No script at all: the password still does not go into the address.
  const bare = await open(false);
  await bare.goto('/login');
  await bare.getByLabel('Парола').fill('Probe-only-1');
  await bare.getByLabel('Имейл').fill('nobody@kantora.test');
  await bare.getByLabel('Имейл').press('Enter');
  await bare.waitForLoadState();
  expect(bare.url()).not.toContain('Probe');
  // Slow scripts: the form waits for them and is then sent once.
  const slow = await open(true);
  let sent = 0;
  slow.on('request', (r) => {
    if (r.url().endsWith('/sign-in/email')) sent++;
  });
  await slow.route('**/_next/static/**/*.js*', async (route) => {
    await new Promise((r) => setTimeout(r, 1500));
    await route.continue();
  });
  await slow.goto('/login', { waitUntil: 'commit' });
  await slow.getByLabel('Парола').fill('Probe-only-1');
  await slow.getByLabel('Имейл').fill('nobody@kantora.test');
  await slow.getByLabel('Имейл').press('Enter');
  expect(sent).toBe(0);
  await expect(slow.getByText('Грешен имейл или парола.')).toBeVisible();
  expect(sent).toBe(1);
  expect(new URL(slow.url()).search).toBe('');
  await bare.context().close();
  await slow.context().close();
});

test('too many requests from one address are stopped', async () => {
  const seen = new Set<number>();
  for (let round = 0; round < 8 && !seen.has(429); round++) {
    const all = await Promise.all(Array.from({ length: 90 }, () => ask(APP, '/health/live')));
    for (const r of all) seen.add(r.status);
  }
  expect([...seen].sort()).toEqual([200, 429]);
  // It passes by itself.
  await expect.poll(async () => (await ask(APP, '/health/live')).status).toBe(200);
});
