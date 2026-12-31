// What the watch of the server says about what it saw (ADR-0077). Pure: watch.sh collects, this
// judges. The texts go to an outside service and to a mailbox, so they hold counts and names of
// parts of the server only: never an office, a person, an address or a line of the log.
import { parameterLabel, yearCoverage } from '../packages/domain/src/legal-watch.ts';

const HOUR = 3_600_000;
/** How much is unusual within one hour. One person who forgot a password is not an attack. */
export const LIMITS = {
  stopped: 3,
  unknown: 30,
  denied: 5,
  refused: 30,
  diskPercent: 80,
  walMb: 2048,
  certificateDays: 14,
  backupHours: 27,
  auditHours: 27,
  logHours: 3,
};
/** Services that must run; `mail` is only for the trial. */
export const SERVICES = ['proxy', 'web', 'panel', 'worker', 'postgres'];

const json = (text, fallback = null) => {
  try {
    return JSON.parse(text);
  } catch {
    return fallback;
  }
};
const hoursSince = (iso, now) => (iso ? (now - Date.parse(iso)) / HOUR : Infinity);

/** `@name` starts a part; what follows is its text up to the next one. */
export function parts(input) {
  const out = {};
  let name = null;
  for (const line of input.split(/\r?\n/)) {
    const m = /^@([a-z]+)$/.exec(line);
    if (m) out[(name = m[1])] = [];
    else if (name && line) out[name].push(line);
  }
  return out;
}

/** The events of the programs: JSON lines, each perhaps after the name of its container. */
export function countEvents(lines) {
  const n = {};
  for (const line of lines) {
    const at = line.indexOf('{"at":');
    const e = at < 0 ? null : json(line.slice(at));
    if (!e || typeof e.event !== 'string') continue;
    n[e.event] = (n[e.event] ?? 0) + 1;
    if (e.level === 'error') n['*error'] = (n['*error'] ?? 0) + 1;
  }
  return n;
}

export function judge(input, now = Date.now()) {
  const p = parts(input);
  const problems = { server: [], program: [], copies: [], security: [], law: [] };

  // The machine and its containers.
  const disk = Number(p.disk?.[0]);
  if (!p.disk?.[0] || !Number.isFinite(disk))
    problems.server.push('Мястото на диска не може да се провери.');
  else if (disk >= LIMITS.diskPercent) {
    const old = Number(p.versions?.[0] ?? 0);
    problems.server.push(
      `Дискът е пълен на ${disk} %.${old > 2 ? ` Пазят се ${old} версии на програмата; старите се махат на ръка.` : ''}`,
    );
  }
  const seen = new Map();
  for (const line of p.containers ?? []) {
    const c = json(line);
    for (const x of Array.isArray(c) ? c : [c]) if (x?.Service) seen.set(x.Service, x);
  }
  for (const s of SERVICES) {
    const c = seen.get(s);
    if (c?.State !== 'running') problems.server.push(`Не работи: ${s}.`);
    else if (c.Health === 'unhealthy') problems.server.push(`Работи, но не отговаря: ${s}.`);
  }
  for (const what of ['site', 'panel']) {
    const [code, days] = (p[what]?.[0] ?? '').split(' ');
    const name = what === 'site' ? 'Сайтът' : 'Панелът';
    if (code !== '200')
      problems.server.push(`${name} не отговаря отвън (${code || 'няма отговор'}).`);
    if (days !== '-' && !(Number(days) >= LIMITS.certificateDays)) {
      problems.server.push(`${name}: сертификатът изтича след ${days || '?'} дни.`);
    }
  }

  // The database about itself.
  const db = json((p.database ?? []).join('\n'));
  if (!db) problems.server.push('Базата не може да се провери.');
  else {
    if (db.walMb > LIMITS.walMb) {
      problems.copies.push(`Чакат ${db.walMb} MB промени, които още не са в копията.`);
    }
    if (
      db.archiveFailed &&
      (!db.archived || Date.parse(db.archiveFailed) > Date.parse(db.archived))
    ) {
      problems.copies.push('Последните промени не стигат до копията.');
    }
    if (db.auditBroken > 0) {
      problems.security.push(
        `Одитният журнал не съвпада (кантори: ${db.auditBroken}). Вижте docs/runbooks/watch.md.`,
      );
    }
    if (hoursSince(db.auditAt, now) > LIMITS.auditHours) {
      problems.program.push('Нощната проверка на одитния журнал не е минала.');
    }
    if (db.jobsFailed > 0) problems.program.push(`Неуспели фонови задачи: ${db.jobsFailed}.`);
    const local = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Sofia' }).format(now);
    const year = Number(local.slice(0, 4));
    // The next year is asked for from December: the budgets come out at its end.
    for (const y of local.slice(5, 7) === '12' ? [year, year + 1] : [year]) {
      const { missing } = yearCoverage(db.legal ?? [], y);
      if (missing.length) {
        problems.law.push(`За ${y} г. липсват: ${missing.map(parameterLabel).join('; ')}.`);
      }
    }
  }

  // The copies, each place by itself.
  const stanza = (json((p.copies ?? []).join('\n')) ?? []).find((s) => s.name === 'kantora');
  if (!stanza) problems.copies.push('Копията не могат да се проверят.');
  for (const [key, where] of [
    [1, 'на сървъра'],
    [2, 'в другия регион'],
  ]) {
    if (!stanza) break;
    const repo = (stanza.repo ?? []).find((r) => r.key === key);
    if (!repo) {
      problems.copies.push(`Няма настроено копие ${where}.`);
      continue;
    }
    if (repo.status?.code !== 0) {
      problems.copies.push(`Копието ${where} не се чете.`);
      continue;
    }
    const last = Math.max(
      0,
      ...(stanza.backup ?? [])
        .filter((b) => b.database?.['repo-key'] === key && !b.error)
        .map((b) => b.timestamp.stop * 1000),
    );
    const hours = (now - last) / HOUR;
    if (hours > LIMITS.backupHours) {
      problems.copies.push(
        last
          ? `Последното копие ${where} е отпреди ${Math.floor(hours)} часа.`
          : `Няма копие ${where}.`,
      );
    }
  }
  if (hoursSince(p.logsent?.[0], now) > LIMITS.logHours) {
    problems.copies.push('Логовете не стигат до другия регион.');
  }

  // The last hour in the log.
  if (!p.logs) problems.program.push('Логът не може да се прочете.');
  const n = countEvents(p.logs ?? []);
  if (n['*error']) problems.program.push(`Грешки за последния час: ${n['*error']}.`);
  for (const [event, limit, text] of [
    ['sign-in.stopped', LIMITS.stopped, 'Спрени опити за вход'],
    ['sign-in.unknown', LIMITS.unknown, 'Опити за вход с непознат имейл'],
    ['access.denied', LIMITS.denied, 'Откази на базата'],
    ['access.refused', LIMITS.refused, 'Откази по роля'],
  ]) {
    if ((n[event] ?? 0) >= limit) problems.security.push(`${text} за последния час: ${n[event]}.`);
  }
  return problems;
}
