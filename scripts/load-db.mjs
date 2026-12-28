// Creates (or, with --drop, removes) the empty database of the load test. Local only.
import { execSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import pg from 'pg';

if (existsSync('.env')) process.loadEnvFile('.env');
const name = process.argv.find((a) => a.startsWith('kantora_load')) ?? 'kantora_load';
const url = new URL(process.env.DATABASE_URL);
if (!['127.0.0.1', 'localhost'].includes(url.hostname) || !/^[a-z_]+$/.test(name)) {
  throw new Error('Local database only.');
}
const admin = new pg.Client({ connectionString: url.toString() });
await admin.connect();
await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
if (!process.argv.includes('--drop')) await admin.query(`CREATE DATABASE ${name}`);
await admin.end();
if (!process.argv.includes('--drop')) {
  url.pathname = `/${name}`;
  execSync('pnpm exec dbmate --no-dump-schema up', {
    stdio: ['ignore', 'ignore', 'inherit'],
    env: { ...process.env, DATABASE_URL: url.toString() },
  });
}
