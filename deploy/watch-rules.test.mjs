import { describe, expect, it } from 'vitest';
import { LEGAL_PARAMETERS } from '../packages/domain/src/legal-watch.ts';
import { countEvents, judge, SERVICES } from './watch-rules.mjs';

const now = Date.parse('2027-03-10T10:00:00Z');
const ago = (hours) => new Date(now - hours * 3_600_000).toISOString();
const legal = Object.keys(LEGAL_PARAMETERS).map((key) => ({
  key,
  validFrom: '2027-01-01',
  validTo: '2027-12-31',
  verifiedAt: '2027-01-05',
}));
const database = {
  walMb: 32,
  archived: ago(0.01),
  archiveFailed: null,
  auditBroken: 0,
  auditAt: ago(8),
  jobsFailed: 0,
  legal,
};
const copy = (key, hours) => ({
  database: { 'repo-key': key },
  error: false,
  timestamp: { stop: Math.floor((now - hours * 3_600_000) / 1000) },
});
const copies = {
  name: 'kantora',
  repo: [
    { key: 1, status: { code: 0 } },
    { key: 2, status: { code: 0 } },
  ],
  backup: [copy(1, 9), copy(2, 9)],
};
const good = {
  disk: '41',
  versions: '2',
  containers: SERVICES.map((Service) =>
    JSON.stringify({ Service, State: 'running', Health: 'healthy' }),
  ).join('\n'),
  site: '200 60',
  panel: '200 60',
  database: JSON.stringify(database),
  copies: JSON.stringify([copies]),
  logsent: ago(0.5),
  logs: '',
};
const text = (parts) =>
  Object.entries(parts)
    .map(([k, v]) => `@${k}\n${v}`)
    .join('\n');
const see = (change = {}) => judge(text({ ...good, ...change }), now);
const db = (change) => ({ database: JSON.stringify({ ...database, ...change }) });
const lines = (n, event, level = 'warn') =>
  Array(n)
    .fill(`web-1  | ${JSON.stringify({ at: ago(0.2), level, event })}`)
    .join('\n');

describe('the watch of the server', () => {
  it('says nothing when all is well', () => {
    expect(see()).toEqual({ server: [], program: [], copies: [], security: [], law: [] });
  });

  it('what it could not see is a problem, never silence', () => {
    const none = judge('', now);
    for (const name of ['server', 'program', 'copies']) expect(none[name], name).not.toEqual([]);
    expect(none.server.join()).toContain('Базата не може да се провери');
    expect(none.program.join()).toContain('Логът не може да се прочете');
    expect(see({ database: 'psql: error' }).server).toEqual(['Базата не може да се провери.']);
  });

  it('the machine: disk, containers, address, certificate', () => {
    expect(see({ disk: '80', versions: '7' }).server[0]).toMatch(/80 %.*7 версии/);
    const some = good.containers.split('\n').slice(1);
    expect(see({ containers: some.join('\n') }).server).toEqual(['Не работи: proxy.']);
    expect(see({ containers: good.containers.replace('healthy', 'unhealthy') }).server).toEqual([
      'Работи, но не отговаря: proxy.',
    ]);
    expect(see({ site: '503 60' }).server).toEqual(['Сайтът не отговаря отвън (503).']);
    expect(see({ panel: '200 13' }).server).toEqual(['Панелът: сертификатът изтича след 13 дни.']);
    expect(see({ site: '200 ?' }).server).toHaveLength(1);
    expect(see({ site: '200 -' }).server).toEqual([]);
  });

  it('the copies: each place by itself, the changes and the log', () => {
    const only = (c) => see({ copies: JSON.stringify([{ ...copies, ...c }]) }).copies;
    expect(only({ backup: [copy(1, 9), copy(2, 40)] })).toEqual([
      'Последното копие в другия регион е отпреди 40 часа.',
    ]);
    expect(only({ backup: [copy(2, 9)] })).toEqual(['Няма копие на сървъра.']);
    expect(only({ backup: [{ ...copy(1, 9), error: true }, copy(2, 9)] })).toHaveLength(1);
    expect(only({ repo: copies.repo.slice(0, 1) })).toEqual([
      'Няма настроено копие в другия регион.',
    ]);
    expect(only({ repo: [copies.repo[0], { key: 2, status: { code: 99 } }] })).toEqual([
      'Копието в другия регион не се чете.',
    ]);
    expect(see(db({ archiveFailed: ago(0) })).copies).toHaveLength(1);
    expect(see(db({ archiveFailed: ago(1) })).copies).toEqual([]);
    expect(see(db({ walMb: 5000 })).copies).toHaveLength(1);
    expect(see({ logsent: '' }).copies).toEqual(['Логовете не стигат до другия регион.']);
  });

  it('the program and the security: the last hour, with room for ordinary mistakes', () => {
    expect(see({ logs: lines(1, 'request.error', 'error') }).program).toEqual([
      'Грешки за последния час: 1.',
    ]);
    expect(see({ logs: lines(2, 'sign-in.stopped') }).security).toEqual([]);
    expect(see({ logs: lines(3, 'sign-in.stopped') }).security).toHaveLength(1);
    expect(see({ logs: lines(5, 'access.denied') }).security).toHaveLength(1);
    expect(see({ logs: lines(30, 'access.refused') }).security).toHaveLength(1);
    expect(see(db({ auditBroken: 1 })).security).toHaveLength(1);
    expect(see(db({ auditAt: ago(28) })).program).toHaveLength(1);
    expect(see(db({ jobsFailed: 2 })).program).toHaveLength(1);
  });

  it('the law: this year always, the next one from December', () => {
    expect(see(db({ legal: [] })).law[0]).toContain('За 2027 г. липсват');
    const december = Date.parse('2027-12-01T10:00:00Z');
    expect(judge(text(good), december).law[0]).toContain('За 2028 г. липсват');
  });

  it('counts only whole lines of ours, and repeats nothing from them', () => {
    const odd =
      'web-1 | {"at":"x","event":\nplain text\nweb-1 | {"at":"x","event":"a","level":"error"}';
    expect(countEvents(odd.split('\n'))).toEqual({ a: 1, '*error': 1 });
    const secret = `web-1 | {"at":"x","level":"error","event":"request.error","path":"/companies/9998019999"}`;
    expect(JSON.stringify(see({ logs: secret }))).not.toContain('9998019999');
  });
});
