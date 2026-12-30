/**
 * The few marks the legal texts use (ADR-0075): `#` title, `##` heading, `- ` item, `| table |`,
 * `**bold**` and `[[blank]]`, a place somebody still has to fill in. Read by the pages of the
 * program and by scripts/legal-docx.mjs, so both show the same text.
 */
export type Span = { kind: 'text' | 'bold' | 'blank'; text: string };
export type Block =
  | { kind: 'title' | 'heading' | 'paragraph'; spans: Span[] }
  | { kind: 'list'; items: Span[][] }
  | { kind: 'table'; head: Span[][]; rows: Span[][][] };

export function parseSpans(text: string): Span[] {
  return text
    .split(/(\*\*.+?\*\*|\[\[.+?\]\])/)
    .filter((part) => part !== '')
    .map((part): Span => {
      if (part.startsWith('**')) return { kind: 'bold', text: part.slice(2, -2) };
      if (part.startsWith('[[')) return { kind: 'blank', text: part.slice(2, -2) };
      return { kind: 'text', text: part };
    });
}

const cells = (line: string) =>
  line
    .replace(/^\||\|$/g, '')
    .split('|')
    .map((c) => parseSpans(c.trim()));

export function parseLegal(source: string): Block[] {
  return source
    .replaceAll('\r\n', '\n')
    .trim()
    .split(/\n{2,}/)
    .map((chunk): Block => {
      const lines = chunk.split('\n').map((l) => l.trim());
      const first = lines[0] ?? '';
      if (first.startsWith('|')) {
        const rows = lines.filter((l) => !/^\|[\s|:-]+\|$/.test(l)).map(cells);
        const width = rows[0]?.length;
        if (rows.some((r) => r.length !== width)) throw new Error(`Uneven table: ${first}`);
        return { kind: 'table', head: rows[0] ?? [], rows: rows.slice(1) };
      }
      if (first.startsWith('- ')) {
        // A line that does not begin an item continues the one above.
        const items = chunk.trim().split(/\n\s*- /);
        return {
          kind: 'list',
          items: items.map((i) => parseSpans(i.replace(/^- /, '').replace(/\s*\n\s*/g, ' '))),
        };
      }
      const text = lines.join(' ');
      if (text.startsWith('## ')) return { kind: 'heading', spans: parseSpans(text.slice(3)) };
      if (text.startsWith('# ')) return { kind: 'title', spans: parseSpans(text.slice(2)) };
      return { kind: 'paragraph', spans: parseSpans(text) };
    });
}
