// The whole server on this computer (ADR-0073): images, a first release, the browser through the
// proxy, a version that does not start, and the database back to a given second.
//   pnpm test:server        (KEEP=1 leaves it running; SKIP_BUILD=1 uses the images from before;
//    ONLY=damage or ONLY=keys goes on with a server that KEEP=1 left, from that part on)
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';

mkdirSync('test-results-server', { recursive: true });
const STATE = 'test-results-server/release';
const env = {
  ...process.env,
  COMPOSE_PROJECT_NAME: 'kantora-check', // Never the volumes of a real server.
  COMPOSE_EXTRA: '../tests/server/compose.check.yml',
  STATE_FILE: `../${STATE}`,
  WATCH_STATE: '../test-results-server/state',
  WATCH_ENV: '../test-results-server/watch.env',
  WATCH_DISK: '.',
  WATCH_CURL: '-k',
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
      '-f',
      'tests/server/compose.check.yml',
      '--profile',
      'trial',
      '--profile',
      'tools',
      '--profile',
      'storage',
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
const deploy = ([name, ...args], input = '') =>
  spawnSync(bash, [`deploy/${name}`, ...args], { env, encoding: 'utf8', input });
const script = (name, input) => deploy([`${name}.sh`, 'server.local.env'], input);
/** A person before and after (keys.spec.ts). */
const browser = (phase) => {
  env.KEYS_PHASE = phase;
  run(process.execPath, [
    'node_modules/@playwright/test/cli.js',
    'test',
    'server/keys',
    '--config',
    'playwright.server.config.ts',
  ]);
  delete env.KEYS_PHASE;
};
/** What the watch says now: { server: 'ok: …', copies: 'fail: …' }. */
const watch = () => {
  const r = script('watch');
  const said = {};
  for (const m of r.stdout.matchAll(
    /^([a-z]+) ((?:ok|fail): [^]*?)(?=\n[a-z]+ (?:ok|fail): |\s*(?![^]))/gm,
  ))
    said[m[1]] = m[2];
  console.log(r.stdout.trim().replace(/^/gm, '        '));
  // The disk of the development computer is not what is tried here.
  said.server = said.server
    ?.replace(/Дискът е пълен на \d+ %\.[^\n]*\n?/, '')
    .replace(/^fail: $/, 'ok: ');
  return said;
};
/** Asks again until the answer comes, for what takes a moment. */
const until = (seconds, ask) => {
  const end = Date.now() + seconds * 1000;
  let last = ask();
  while (!last && Date.now() < end) {
    sql('postgres', 'SELECT pg_sleep(2)');
    last = ask();
  }
  return last;
};
/** The nightly check of the audit log, now. */
/** A copy that fails must not take the database down with it. */
const calm = () => {
  const { stdout, stderr } = spawnSync('docker', ['logs', 'kantora-check-postgres-1'], {
    encoding: 'utf8',
    maxBuffer: 1e9,
  });
  const log = stdout + stderr;
  expect(
    log.includes('ready to accept connections') &&
      !log.includes('terminating any other active server processes'),
    'the database has not restarted by itself',
  );
};
const auditNow = () => {
  const before = sql('postgres', 'SELECT coalesce(max(id), 0) FROM app.audit_check');
  sql('postgres', `INSERT INTO pgboss.job (name) VALUES ('audit-chain-check')`);
  expect(
    until(
      40,
      () =>
        sql('postgres', `SELECT count(*) > 0 FROM app.audit_check WHERE id > ${before}`) === 't',
    ),
    'the check of the audit log ran',
  );
  sql('postgres', 'SELECT pg_sleep(2)');
};
/** What the other region holds of the log, compared with the audit log. */
const auditHeads = () => {
  const log = dc(
    'run',
    '--rm',
    '-T',
    '--entrypoint',
    'bash',
    '-v',
    'kantora-check_storage:/data',
    'secrets',
    '-c',
    "find /data/buckets/kantora/log -name '*.gz' | sort | xargs cat | gunzip",
  );
  return script('audit-heads', log);
};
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
  if (!process.env.ONLY) {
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
  }

  if (process.env.ONLY !== 'keys') {
    step('The other region');
    // What an earlier rehearsal left there is with another key.
    dc('rm', '-sf', 'storage');
    // A certificate for the stand-in, from the authority of the rehearsal itself.
    dc(
      'run',
      '--rm',
      '-T',
      '--entrypoint',
      'bash',
      '-v',
      'kantora-check_storage:/data',
      'secrets',
      '-c',
      `
    set -e; cd /secrets/ca; cp ca.crt storage-ca.crt; rm -f ../postgres/pgbackrest.d/repo2.conf; rm -rf /data/buckets; mkdir -p /data/buckets/kantora
    openssl req -new -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes -subj /CN=storage -keyout storage.key -out /tmp/s.csr
    openssl x509 -req -in /tmp/s.csr -CA ca.crt -CAkey ca.key -CAcreateserial -days 30 -extfile <(echo subjectAltName=DNS:storage) -out storage.crt`,
    );
    dc('up', '-d', 'storage');
    rmSync('test-results-server/state', { recursive: true, force: true });
    // No stand-in for the service that sends the notices: our own site answers "no such page", which
    // shows the address and that a notice which is not taken is not passed over in silence.
    writeFileSync(
      'test-results-server/watch.env',
      'ALERT_URL=https://app.kantora.localhost:8443/ping\n',
    );
    const alone = watch();
    expect(
      /Няма настроено копие в другия регион/.test(alone.copies),
      'without it the watch says so',
    );
    // As if the database were sending its changes just now: the script must wait for its turn.
    dc(
      'exec',
      '-d',
      '-u',
      'postgres',
      'postgres',
      'flock',
      '/tmp/pgbackrest/kantora-archive-1.lock',
      'sleep',
      '15',
    );
    const offsite = script('offsite', 'storage:7443\nnl-ams\nkantora\nrehearsal\nrehearsal-only\n');
    if (offsite.status !== 0) console.log(offsite.stdout.slice(-3000), offsite.stderr.slice(-3000));
    expect(offsite.status === 0, 'the first copy there is made');
    expect(
      !`${offsite.stdout}${offsite.stderr}`.includes('rehearsal-only'),
      'its key is not shown',
    );
    const nightly = script('backup');
    expect(
      nightly.status === 0 && /Copy 2 made/.test(nightly.stdout),
      'the nightly copy goes to both',
    );
    auditNow();
    const sent = script('logs');
    if (sent.status !== 0) console.log(sent.stderr.slice(-2000));
    expect(sent.status === 0, 'the log is sent');
    const heads = auditHeads();
    console.log(`        ${heads.stdout.trim()} ${heads.stderr.trim().slice(-500)}`);
    expect(heads.status === 0, 'the audit log agrees with what is written there');
    const well = watch();
    for (const name of ['server', 'copies', 'security'])
      expect(well[name]?.startsWith('ok'), `the watch: ${name} is well`);
    expect(
      dc('logs', '--no-color', 'web').includes('/ping/server'),
      'the notices go to their address',
    );

    step('Damage on purpose');
    const row = sql(
      'postgres',
      "SELECT id || ' ' || encode(hash, 'hex') FROM app.audit_log WHERE office_id IS NOT NULL ORDER BY id DESC LIMIT 1",
    ).split(' ');
    const rewrite = (hash) =>
      sql(
        'postgres',
        `BEGIN; SET LOCAL session_replication_role = replica; UPDATE app.audit_log SET hash = decode('${hash}', 'hex') WHERE id = ${row[0]}; COMMIT`,
      );
    rewrite('00'.repeat(32));
    auditNow();
    expect(auditHeads().status === 1, 'a changed audit log does not agree with the other region');
    dc('stop', 'worker', 'storage');
    const mark = readFileSync('test-results-server/state/log-sent', 'utf8');
    expect(
      script('logs').status !== 0 &&
        readFileSync('test-results-server/state/log-sent', 'utf8') === mark,
      'a log that is not taken stays to be sent',
    );
    sql('postgres', 'SELECT pg_switch_wal()');
    until(
      100,
      () =>
        sql(
          'postgres',
          "SELECT last_failed_time > coalesce(last_archived_time, last_failed_time - interval '1s') FROM pg_stat_archiver",
        ) === 't',
    );
    const ill = watch();
    expect(/^fail: .*worker/.test(ill.server), 'a stopped program is noticed');
    expect(/^fail/.test(ill.copies), 'a region that does not answer is noticed');
    expect(/^fail: .*журнал/.test(ill.security), 'a changed audit log is noticed');
    rewrite(row[1]);

    step('A version that does not start, while the other region does not answer');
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
    dc('up', '-d', 'storage');
    auditNow();
    expect(script('logs').status === 0, 'the log catches up');
    expect(
      until(
        120,
        () =>
          sql(
            'postgres',
            "SELECT last_archived_time > coalesce(last_failed_time, last_archived_time - interval '1s') FROM pg_stat_archiver",
          ) === 't',
      ),
      'the changes catch up',
    );
    const again = watch();
    for (const name of ['server', 'copies', 'security'])
      expect(again[name]?.startsWith('ok'), `the watch: ${name} is well again`);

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
    env.REPO = '2';
    run(bash, ['deploy/restore.sh', target, 'server.local.env'], true);
    delete env.REPO;
    expect(
      sql('restored', 'SELECT v FROM public.probe') === 'here' &&
        sql('restored', 'SELECT count(*) FROM app.office') === offices,
      'the same from the other region alone',
    );
    dc('rm', '-sf', 'restored');
    sql('postgres', 'DROP TABLE public.probe');
  }

  step('New keys, one after the other');
  browser('before');
  const passwords = () =>
    sql(
      'postgres',
      `SELECT md5(string_agg(rolpassword, '' ORDER BY rolname)) FROM pg_authid WHERE rolname LIKE 'kantora%'`,
    );
  const encrypted = () =>
    sql(
      'postgres',
      `SELECT string_agg(DISTINCT split_part(egn_enc, '.', 1), ',') FROM app.employee`,
    );
  const had = passwords();
  const was = encrypted();
  for (const kind of ['field', 'index', 'login', 'database']) {
    const r = deploy(['new-key.sh', kind, 'server.local.env']);
    if (r.status !== 0) console.log(r.stdout.slice(-3000), r.stderr.slice(-3000));
    expect(r.status === 0 && r.stdout.includes('works'), `a new key: ${kind}`);
  }
  // Stopped in the middle: the site stays down until the change is finished.
  const extra = env.COMPOSE_EXTRA;
  env.COMPOSE_EXTRA = '../test-results-server/broken.yml';
  writeFileSync(
    'test-results-server/broken.yml',
    readFileSync('tests/server/compose.check.yml', 'utf8').replace(
      /^services:$/m,
      "services:\n  rekey: { command: ['dist/none.js'] }",
    ),
  );
  const half = deploy(['new-key.sh', 'index', 'server.local.env']);
  env.COMPOSE_EXTRA = extra;
  expect(half.status !== 0 && /NOT FINISHED/.test(half.stdout), 'a change that stops says so');
  expect(!dc('ps', '--services', '--status', 'running').includes('web'), 'and the site stays down');
  const resumed = deploy(['new-key.sh', 'resume', 'server.local.env']);
  if (resumed.status !== 0) console.log(resumed.stdout.slice(-3000), resumed.stderr.slice(-3000));
  expect(resumed.status === 0, 'resume finishes it');
  expect(
    encrypted() !== was && /^v\d+$/.test(encrypted()),
    `the fields are with ${encrypted()} only`,
  );
  expect(passwords() !== had, 'the passwords for the database are other ones');
  browser('after');
  auditNow();
  expect(watch().security?.startsWith('ok'), 'the audit log is whole');

  calm();

  step('The server is gone: a new one from the other region and the copy of the secrets');
  const COPY = '../test-results-server/secrets.copy';
  const PASSWORD = 'rehearsal password only';
  rmSync('test-results-server/secrets.copy', { force: true });
  expect(
    deploy(['secrets-copy.sh', 'save', COPY, 'server.local.env'], 'short\n').status !== 0,
    'a short password is refused',
  );
  const saved = deploy(['secrets-copy.sh', 'save', COPY, 'server.local.env'], `${PASSWORD}\n`);
  if (saved.status !== 0) console.log(saved.stdout, saved.stderr.slice(-2000));
  expect(saved.status === 0, 'the copy of the secrets is made and opened');
  expect(script('backup').status === 0, 'the nightly copy');
  sql(
    'postgres',
    `DROP TABLE IF EXISTS public.probe; CREATE TABLE public.probe AS SELECT 'last'::text AS v`,
  );
  const wal = sql('postgres', 'SELECT pg_walfile_name(pg_switch_wal())');
  expect(
    until(
      90,
      () => sql('postgres', `SELECT last_archived_wal >= '${wal}' FROM pg_stat_archiver`) === 't',
    ),
    'the last change is in the copies',
  );
  const all = sql('postgres', 'SELECT count(*) FROM app.audit_log');
  dc('down', '--remove-orphans');
  for (const v of run(
    'docker',
    ['volume', 'ls', '-q', '--filter', 'label=com.docker.compose.project=kantora-check'],
    true,
  )
    .trim()
    .split('\n')) {
    if (v !== 'kantora-check_storage') run('docker', ['volume', 'rm', v], true);
  }
  rmSync(STATE, { force: true });
  expect(
    deploy(['secrets-copy.sh', 'load', COPY, 'server.local.env'], 'another password entirely\n')
      .status !== 0,
    'a wrong password does not open it',
  );
  const began = Date.now();
  const loaded = deploy(['secrets-copy.sh', 'load', COPY, 'server.local.env'], `${PASSWORD}\n`);
  if (loaded.status !== 0) console.log(loaded.stdout, loaded.stderr.slice(-2000));
  expect(loaded.status === 0, 'the secrets are back');
  expect(
    deploy(['secrets-copy.sh', 'load', COPY, 'server.local.env'], `${PASSWORD}\n`).status !== 0,
    'and are not written over',
  );
  dc('up', '-d', 'storage');
  env.ONLY_SETTINGS = '1';
  expect(
    script('offsite', 'storage:7443\nnl-ams\nkantora\nrehearsal\nrehearsal-only\n').status === 0,
    'the other region is set',
  );
  delete env.ONLY_SETTINGS;
  env.REPO = '2';
  const rebuilt = deploy(['rebuild.sh', 'latest', 'server.local.env']);
  delete env.REPO;
  console.log(rebuilt.stdout.trim().split('\n').slice(-3).join('\n').replace(/^/gm, '        '));
  if (rebuilt.status !== 0) console.log(rebuilt.stdout, rebuilt.stderr.slice(-3000));
  expect(
    rebuilt.status === 0,
    `the server works again (${Math.round((Date.now() - began) / 1000)} s)`,
  );
  expect(
    sql('postgres', 'SELECT v FROM public.probe') === 'last' &&
      sql('postgres', 'SELECT count(*) FROM app.audit_log') === all,
    'nothing is lost',
  );
  browser('after');
  expect(script('logs').status === 0, 'the log goes there again');
  const back = watch();
  for (const name of ['server', 'copies'])
    expect(back[name]?.startsWith('ok'), `the watch: ${name} is well`);

  step('The database of a working server back to a second');
  sql('postgres', 'SELECT pg_sleep(1.5)');
  const second = sql('postgres', 'SELECT now()');
  sql('postgres', 'SELECT pg_sleep(1.5)');
  sql('postgres', `UPDATE public.probe SET v = 'wrong'`);
  const wal2 = sql('postgres', 'SELECT pg_walfile_name(pg_switch_wal())');
  until(
    90,
    () => sql('postgres', `SELECT last_archived_wal >= '${wal2}' FROM pg_stat_archiver`) === 't',
  );
  const undone = deploy(['rebuild.sh', second, 'server.local.env']);
  if (undone.status !== 0) console.log(undone.stdout.slice(-2000), undone.stderr.slice(-3000));
  expect(
    undone.status === 0 && sql('postgres', 'SELECT v FROM public.probe') === 'last',
    `as of ${second}`,
  );
  expect(/The database until now is in/.test(undone.stdout), 'the one before is kept');
  browser('after');
  sql('postgres', 'DROP TABLE public.probe');
  calm();

  console.log('\nThe server check passed.');
} finally {
  for (const t of ['web', 'worker', 'tools', 'postgres'])
    spawnSync('docker', ['rmi', `kantora/${t}:broken`]);
  if (!process.env.KEEP) dc('down', '-v', '--remove-orphans');
}
