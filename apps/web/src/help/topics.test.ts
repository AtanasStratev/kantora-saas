import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { matchScore } from '@kantora/domain';
import { describe, expect, it } from 'vitest';
import { HELP_GROUPS, HELP_TOPICS, helpTopic, topicForPath } from './topics';

const routes = readdirSync(join(import.meta.dirname, '../app/(app)'), {
  recursive: true,
  encoding: 'utf8',
})
  .map((f) => `/${f.replaceAll('\\', '/')}`)
  .filter((f) => f.endsWith('/page.tsx'))
  .map((f) => f.slice(0, -'/page.tsx'.length) || '/');

describe('help', () => {
  it('has a topic for every screen, and no screen that does not exist', () => {
    expect(routes.length).toBeGreaterThan(60);
    const covered = HELP_TOPICS.flatMap((t) => t.screens);
    expect(routes.filter((r) => !covered.includes(r))).toEqual([]);
    expect(covered.filter((s) => !routes.includes(s))).toEqual([]);
    expect(new Set(covered).size).toBe(covered.length);
  });

  it('has unique ids, known groups, links that lead somewhere and something to read', () => {
    expect(new Set(HELP_TOPICS.map((t) => t.id)).size).toBe(HELP_TOPICS.length);
    for (const g of HELP_GROUPS) expect(HELP_TOPICS.some((t) => t.group === g)).toBe(true);
    for (const t of HELP_TOPICS) {
      expect(
        (t.see ?? []).filter((id) => !helpTopic(id) || id === t.id),
        t.id,
      ).toEqual([]);
      expect((t.steps?.length ?? 0) + (t.notes?.length ?? 0) + (t.see?.length ?? 0)).not.toBe(0);
    }
  });

  it('finds the topic of a path, the exact route first', () => {
    expect(topicForPath('/assets/new')?.id).toBe('assets');
    expect(topicForPath('/assets/import')?.id).toBe('assets-import');
    expect(topicForPath('/assets/7f3c/plan')?.id).toBe('asset-plan');
    expect(topicForPath('/')?.id).toBe('first-steps');
    expect(topicForPath('/no/such/page')).toBeUndefined();
  });

  it('mixes no Latin letters into Bulgarian words', () => {
    const mixed = JSON.stringify(HELP_TOPICS).match(/[а-яА-Я][a-zA-Z]|[a-zA-Z][а-яА-Я]/g);
    expect(mixed).toBeNull();
  });

  it.each([
    ['сторно', 'journal'],
    ['началните салда', 'first-steps'],
    ['загубен телефон', 'team'],
    ['ПКО', 'cash'],
  ])('„%s“ leads to a useful topic', (query, id) => {
    const found = HELP_TOPICS.filter(
      (t) =>
        matchScore(`${t.title} ${t.words} ${t.intro} ${t.steps?.join(' ') ?? ''}`, query) >= 60,
    );
    expect(found.map((t) => t.id)).toContain(id);
  });
});
