import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { LEGAL_DOCUMENTS } from './documents';
import { parseLegal, parseSpans } from './markup';

const drafts = ['register', 'questions'].map((name) => ({
  title: name,
  source: readFileSync(
    join(import.meta.dirname, `../../../../docs/legal-drafts/${name}.md`),
    'utf8',
  ),
}));

describe('legal texts', () => {
  it('reads the marks', () => {
    expect(parseSpans('а **б** [[в]]')).toEqual([
      { kind: 'text', text: 'а ' },
      { kind: 'bold', text: 'б' },
      { kind: 'text', text: ' ' },
      { kind: 'blank', text: 'в' },
    ]);
    expect(parseLegal('- едно\n  две\n- три')).toEqual([
      {
        kind: 'list',
        items: [[{ kind: 'text', text: 'едно две' }], [{ kind: 'text', text: 'три' }]],
      },
    ]);
    expect(() => parseLegal('| а | б |\n|---|---|\n| в |')).toThrow('Uneven table');
  });

  it.each([...LEGAL_DOCUMENTS, ...drafts])('$title: whole, with no mark left over', (d) => {
    const blocks = parseLegal(d.source);
    expect(blocks.filter((b) => b.kind === 'title')).toHaveLength(1);
    const spans = blocks.flatMap((b) => {
      if (b.kind === 'list') return b.items.flat();
      if (b.kind === 'table') return [b.head, ...b.rows].flat(2);
      return b.spans;
    });
    expect(spans.filter((s) => /\*\*|\[\[|\]\]|^(#|- |\|)/.test(s.text))).toEqual([]);
    expect(d.source).not.toMatch(/[а-яА-Я][a-zA-Z]|[a-zA-Z][а-яА-Я]/);
  });

  it('numbers every clause under its own section, without gaps', () => {
    for (const d of LEGAL_DOCUMENTS) {
      let section = 0;
      let clause = 0;
      for (const b of parseLegal(d.source)) {
        if (b.kind !== 'heading' && b.kind !== 'paragraph') continue;
        const text = b.spans.map((s) => s.text).join('');
        const heading = /^(\d+)\. /.exec(text);
        const numbered = /^(\d+)\.(\d+)\. /.exec(text);
        if (b.kind === 'heading' && heading) {
          expect(Number(heading[1]), text).toBe(++section);
          clause = 0;
        } else if (numbered) {
          expect([Number(numbered[1]), Number(numbered[2])], text).toEqual([section, ++clause]);
        }
      }
    }
  });

  it('is not in force while a place is still to be filled in', () => {
    for (const d of LEGAL_DOCUMENTS) {
      if (d.inForceFrom !== null) expect(d.source).not.toContain('[[');
    }
  });
});
