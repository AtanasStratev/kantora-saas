// The whole server on this computer (ADR-0073): images, a first release, the browser through the
// proxy, a version that does not start, and the database back to a given second.
//   pnpm test:server        (KEEP=1 leaves it running; SKIP_BUILD=1 uses the images from before)
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync } from 'node:fs';

mkdirSync('test-results-server', { recursive: true });
const STATE = 'test-results-server/release';
const env = {
  ...process.env,
  COMPOSE_PROJECT_NAME: 'kantora-check', // Never the volumes of a real server.
  COMPOSE_EXTRA: '../tests/server/compose.check.yml',
  STATE_FILE: `../${STATE}`,
  RELEASE: 'check',
  MSYS_NO_PATHCONV: '1',
  MAILPIT_URL: 'http://127.0.0.1:8026',
};
const bash = process.platform === 'win32' ? 'C:/Program Files/Git/bin/bash.exe' : 'bash';
const run = (cmd, args, quiet = false) =>
  execFileSync(cmd, args, { env, stdio: quiet ? 'pipe' : 'inherit', encoding: 'utf8' });
const dc = (...args) =>
  run(
    'docker',
    [
      'compose',
      '--env-file',
      'deploy/server.local.env',
      '-f',
      'deploy/compose.yml',
      '--profile',
      'trial',
      '--profile',
      'tools',
      ...args,
    ],
    true,
  );
const sql = (service, q) =>
  dc(
    'exec',
    '-T',
    '-u',
    'postgres',
    service,
    'psql',
    '-U',
    'postgres',
    '-d',
    'kantora',
    '-Atc',
    q,
  ).trim();
const release = (version) =>
  spawnSync(bash, ['deploy/release.sh', version, 'server.local.env'], { env, encoding: 'utf8' });
const expect = (ok, what) => {
  if (!ok) throw new Error(`FAILED: ${what}`);
  console.log(`OK    ${what}`);
};
const step = (name) => console.log(`\n${new Date().toISOString().slice(11, 19)}  ${name}`);

if (!process.env.SKIP_BUILD) {
  step('Images');
  run('docker', ['build', '-q', '-t', 'kantora/postgres:check', 'deploy/postgres']);
  for (const t of ['web', 'worker', 'tools']) {
    run('docker', [
      'build',
      '-q',
      '-f',
      'deploy/Dockerfile',
      '--target',
      t,
      '-t',
      `kantora/${t}:check`,
      '.',
    ]);
  }
}
try {
  step('First release, on an empty server');
  dc('down', '-v', '--remove-orphans');
  rmSync(STATE, { force: true });
  const first = release('check');
  if (first.status !== 0) console.log(first.stdout.slice(-3000), first.stderr.slice(-3000));
  expect(
    first.status === 0 && readFileSync(STATE, 'utf8').trim() === 'check',
    'the first release works',
  );

  step('Browser, through the proxy');
  run(process.execPath, [
    'node_modules/@playwright/test/cli.js',
    'test',
    '--config',
    'playwright.server.config.ts',
  ]);

  step('Back to a given second');
  sql('postgres', `CREATE TABLE public.probe AS SELECT 'here'::text AS v`);
  const offices = sql('postgres', 'SELECT count(*) FROM app.office');
  sql('postgres', 'SELECT pg_sleep(1.5)');
  const target = sql('postgres', 'SELECT now()');
  sql('postgres', 'SELECT pg_sleep(1.5)');
  sql('postgres', `UPDATE public.probe SET v = 'lost'`);
  sql('postgres', 'SELECT pg_switch_wal()');
  sql('postgres', 'SELECT pg_sleep(3)');
  run(bash, ['deploy/restore.sh', target, 'server.local.env'], true);
  expect(sql('restored', 'SELECT v FROM public.probe') === 'here', `the copy is as of ${target}`);
  expect(
    sql('postgres', 'SELECT v FROM public.probe') === 'lost',
    'the real database is untouched',
  );
  expect(sql('restored', 'SELECT count(*) FROM app.office') === offices, 'with the same offices');
  dc('rm', '-sf', 'restored');
  sql('postgres', 'DROP TABLE public.probe');

  step('A version that does not start');
  for (const t of ['worker', 'tools', 'postgres'])
    run('docker', ['tag', `kantora/${t}:check`, `kantora/${t}:broken`]);
  execFileSync('docker', ['build', '-q', '-t', 'kantora/web:broken', '-'], {
    input: 'FROM kantora/web:check\nCMD ["no-such-file.js"]\n',
  });
  const broken = release('broken');
  expect(broken.status !== 0, 'the broken version is refused');
  expect(/Version check is back/.test(broken.stdout), 'the version before it works again');
  expect(readFileSync(STATE, 'utf8').trim() === 'check', 'and is the one on record');
  expect(
    dc('images', '--format', 'json').includes('"Tag":"check"'),
    'its containers are the ones running',
  );
  console.log('\nThe server check passed.');
} finally {
  for (const t of ['web', 'worker', 'tools', 'postgres'])
    spawnSync('docker', ['rmi', `kantora/${t}:broken`]);
  if (!process.env.KEEP) dc('down', '-v', '--remove-orphans');
}
