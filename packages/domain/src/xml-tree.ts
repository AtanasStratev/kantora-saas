/**
 * A small strict XML reader for files the user uploads (CAMT.053, ADR-0029). It builds a
 * tree of elements with their namespace, attributes and text. It never resolves anything
 * outside the file: a DOCTYPE is refused outright, so external entities and entity
 * expansion cannot happen. Only the five XML entities and character references are read.
 */
export type XmlNode = {
  /** Local name, without the prefix. */
  name: string;
  /** Namespace URI ('' when none). */
  ns: string;
  attrs: Record<string, string>;
  children: XmlNode[];
  /** The element's own text (CDATA included), not its children's. */
  text: string;
};

export type XmlParse = { ok: true; root: XmlNode } | { ok: false; error: string };

const MAX_DEPTH = 64;
const NAME = /^[A-Za-z_][\w.-]*(:[A-Za-z_][\w.-]*)?$/;
const ATTR = /([^\s=]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
const ENTITIES: Record<string, string> = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };

function decode(s: string): string | null {
  let bad = false;
  const out = s.replace(/&([^;\s]{1,10});|&/g, (m, ref: string | undefined) => {
    if (ref === undefined) {
      bad = true;
      return m;
    }
    if (ref.startsWith('#')) {
      const code = ref.startsWith('#x') ? parseInt(ref.slice(2), 16) : parseInt(ref.slice(1), 10);
      if (!Number.isInteger(code) || code < 1 || code > 0x10ffff) {
        bad = true;
        return m;
      }
      return String.fromCodePoint(code);
    }
    const e = ENTITIES[ref];
    if (e === undefined) bad = true;
    return e ?? m;
  });
  return bad ? null : out;
}

type Open = { node: XmlNode; raw: string; scope: Record<string, string> };

export function parseXml(input: string): XmlParse {
  const src = input.replace(/^\uFEFF/, '');
  const fail = (error: string): XmlParse => ({ ok: false, error });
  const stack: Open[] = [];
  let root: XmlNode | null = null;
  let i = 0;
  while (i < src.length) {
    const lt = src.indexOf('<', i);
    const textEnd = lt === -1 ? src.length : lt;
    if (textEnd > i) {
      const raw = src.slice(i, textEnd);
      const top = stack[stack.length - 1];
      if (top) {
        const t = decode(raw);
        if (t === null) return fail('Неразпознат знак „&“ в текста на файла.');
        top.node.text += t;
      } else if (raw.trim()) return fail('Текст извън основния елемент на XML.');
    }
    if (lt === -1) break;
    if (src.startsWith('<?', lt)) {
      const end = src.indexOf('?>', lt + 2);
      if (end === -1) return fail('Незатворена инструкция „<?“.');
      i = end + 2;
    } else if (src.startsWith('<!--', lt)) {
      const end = src.indexOf('-->', lt + 4);
      if (end === -1) return fail('Незатворен коментар.');
      i = end + 3;
    } else if (src.startsWith('<![CDATA[', lt)) {
      const end = src.indexOf(']]>', lt + 9);
      const top = stack[stack.length - 1];
      if (end === -1 || !top) return fail('Неправилна секция CDATA.');
      top.node.text += src.slice(lt + 9, end);
      i = end + 3;
    } else if (src.startsWith('<!', lt)) {
      return fail('Файлът съдържа DOCTYPE: такива XML файлове не се приемат.');
    } else if (src.startsWith('</', lt)) {
      const end = src.indexOf('>', lt);
      if (end === -1) return fail('Незатворен таг.');
      const name = src.slice(lt + 2, end).trim();
      const top = stack.pop();
      if (!top || top.raw !== name) return fail(`Неочакван затварящ таг </${name}>.`);
      i = end + 1;
    } else {
      // Find the end of the tag, skipping quoted attribute values.
      let j = lt + 1;
      let quote = '';
      for (; j < src.length; j++) {
        const ch = src[j];
        if (quote) {
          if (ch === quote) quote = '';
        } else if (ch === '"' || ch === "'") quote = ch;
        else if (ch === '>') break;
      }
      if (j >= src.length) return fail('Незатворен таг.');
      let body = src.slice(lt + 1, j);
      const selfClosing = body.endsWith('/');
      if (selfClosing) body = body.slice(0, -1);
      const m = /^([^\s/>]+)([\s\S]*)$/.exec(body);
      const raw = m?.[1] ?? '';
      if (!NAME.test(raw)) return fail(`Неправилно име на елемент „${raw.slice(0, 40)}“.`);
      const rest = m?.[2] ?? '';
      if (rest.replace(ATTR, '').trim()) return fail(`Неправилни атрибути в <${raw}>.`);
      const parent = stack[stack.length - 1];
      const scope: Record<string, string> = { ...(parent?.scope ?? {}) };
      const rawAttrs: [string, string][] = [];
      for (const a of rest.matchAll(ATTR)) {
        const value = decode(a[2] ?? a[3] ?? '');
        if (value === null) return fail(`Неразпознат знак „&“ в атрибут на <${raw}>.`);
        const key = a[1] ?? '';
        if (key === 'xmlns') scope[''] = value;
        else if (key.startsWith('xmlns:')) scope[key.slice(6)] = value;
        else rawAttrs.push([key, value]);
      }
      const colon = raw.indexOf(':');
      const prefix = colon === -1 ? '' : raw.slice(0, colon);
      const ns = scope[prefix];
      if (prefix && ns === undefined) return fail(`Непознат префикс „${prefix}“.`);
      const node: XmlNode = {
        name: colon === -1 ? raw : raw.slice(colon + 1),
        ns: ns ?? '',
        attrs: Object.fromEntries(rawAttrs.map(([k, v]) => [k.slice(k.indexOf(':') + 1), v])),
        children: [],
        text: '',
      };
      if (parent) parent.node.children.push(node);
      else if (root) return fail('XML има повече от един основен елемент.');
      else root = node;
      if (!selfClosing) {
        if (stack.length >= MAX_DEPTH) return fail('XML е вложен твърде дълбоко.');
        stack.push({ node, raw, scope });
      }
      i = j + 1;
    }
  }
  if (stack.length) return fail(`Незатворен елемент <${stack[stack.length - 1]?.raw ?? ''}>.`);
  if (!root) return fail('Файлът не съдържа XML.');
  return { ok: true, root };
}

/** The first child at the path of local names, e.g. child(n, 'Acct', 'Id', 'IBAN'). */
export function child(node: XmlNode | undefined, ...path: string[]): XmlNode | undefined {
  let n = node;
  for (const p of path) n = n?.children.find((c) => c.name === p);
  return n;
}

/** All children with this local name. */
export const children = (node: XmlNode | undefined, name: string): XmlNode[] =>
  node ? node.children.filter((c) => c.name === name) : [];

/** Trimmed text at the path, '' when absent. */
export const textAt = (node: XmlNode | undefined, ...path: string[]): string =>
  child(node, ...path)?.text.trim() ?? '';
