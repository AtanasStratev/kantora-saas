// Before a new version starts: the migrations, then the login roles with their passwords. Runs as
// the owner of the schema, which bypasses row level security but is not a superuser (ADR-0073).
import { execFileSync } from 'node:child_process';
import pg from 'pg';

const ROLES = [
  ['kantora_app', 'app_user', 'APP_PASSWORD'],
  ['kantora_auth', 'auth_service', 'AUTH_PASSWORD'],
  ['kantora_worker', 'worker_service', 'WORKER_PASSWORD'],
  ['kantora_panel', 'panel_service', 'PANEL_PASSWORD'],
];

execFileSync('dbmate', ['--no-dump-schema', '--wait', 'up'], { stdio: 'inherit' });

const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
await client.connect();
try {
  for (const [login, group, secret] of ROLES) {
    const password = process.env[secret];
    if (!password) throw new Error(`${secret} is not set.`);
    const { rowCount } = await client.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [login]);
    if (!rowCount) await client.query(`CREATE ROLE ${login}`);
    await client.query(
      `ALTER ROLE ${login} LOGIN NOBYPASSRLS PASSWORD ${client.escapeLiteral(password)}`,
    );
    await client.query(`GRANT ${group} TO ${login}`);
    // Nobody else may connect: the right was taken from PUBLIC when the database was made.
    await client.query(`GRANT CONNECT ON DATABASE kantora TO ${login}`);
  }
  console.log('Migrations and roles are ready.');
} catch (err) {
  // The message of the database may quote the statement, with the password in it.
  console.error(`Roles failed: ${err?.code ?? 'error'}`);
  process.exitCode = 1;
} finally {
  await client.end();
}
