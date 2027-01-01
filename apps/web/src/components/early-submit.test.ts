import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

describe('forms', () => {
  it('never put what was typed in the address: onSubmit always comes with method="post"', () => {
    const root = join(import.meta.dirname, '..');
    const files = readdirSync(root, { recursive: true, encoding: 'utf8' }).filter((f) =>
      f.endsWith('.tsx'),
    );
    let forms = 0;
    const bad: string[] = [];
    for (const f of files) {
      for (const part of readFileSync(join(root, f), 'utf8')
        .split(/<form(?=[\s>])/)
        .slice(1)) {
        const tag = part.slice(0, part.search(/[^=]>/));
        if (!tag.includes('onSubmit')) continue;
        forms++;
        // The search of a list is meant to be in the address, so that Back and a saved link work.
        if (tag.includes('role="search"')) continue;
        if (!tag.includes('method="post"')) bad.push(f);
      }
    }
    expect(forms).toBeGreaterThan(60);
    expect(bad).toEqual([]);
  });
});
