// Starts the PRODUCTION build against its own scratch database, with the log in a file
// (ADR-0069). `next dev` logs and fails in another way, so it proves nothing about logs.
import { execFileSync, execSync, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createWriteStream, existsSync, mkdirSync } from 'node:fs';
import pg from 'pg';

if (existsSync('.env')) process.loadEnvFile('.env');
const DB = 'kantora_prod_check';
const PORT = '3100';
const at = (url) => {
  const u = new URL(url);
  if (!['127.0.0.1', 'localhost'].includes(u.hostname)) throw new Error('Local database only.');
  u.pathname = `/${DB}`;
  return u.toString();
};
const adminUrl = process.env.DATABASE_URL;
const target = at(adminUrl);
const admin = new pg.Client({ connectionString: adminUrl });
await admin.connect();
await admin.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`);
await admin.query(`CREATE DATABASE ${DB}`);
await admin.end();
execSync('pnpm exec dbmate --no-dump-schema up', {
  stdio: ['ignore', 'ignore', 'inherit'],
  env: { ...process.env, DATABASE_URL: target },
});

// Production settings: random secrets for this run, none of the development keys.
const key = () => randomBytes(32).toString('base64');
const env = {
  ...process.env,
  NODE_ENV: 'production',
  DATABASE_URL: '',
  APP_DATABASE_URL: at(process.env.APP_DATABASE_URL),
  AUTH_DATABASE_URL: at(process.env.AUTH_DATABASE_URL),
  BETTER_AUTH_URL: `http://localhost:${PORT}`,
  BETTER_AUTH_SECRET: key(),
  AUTH_RATE_LIMIT_MULTIPLIER: '1',
  VIES_API_URL: 'https://ec.europa.eu/taxation_customs/vies/rest-api',
  FIELD_ENCRYPTION_KEYS: `v1:${key()}`,
  FIELD_ENCRYPTION_CURRENT: 'v1',
  FIELD_INDEX_KEY: key(),
};
const next = ['node_modules/next/dist/bin/next'];
if (!process.env.SKIP_BUILD) {
  execFileSync(process.execPath, [...next, 'build'], { cwd: 'apps/web', stdio: 'inherit', env });
}
mkdirSync('test-results-prod', { recursive: true });
const log = createWriteStream('test-results-prod/server.log');
const server = spawn(process.execPath, [...next, 'start', '--port', PORT], {
  cwd: 'apps/web',
  env,
});
server.stdout.pipe(log, { end: false });
server.stderr.pipe(log, { end: false });
server.on('exit', (code) => process.exit(code ?? 1));
for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => server.kill());
