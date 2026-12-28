/**
 * What may be written in a server log (ADR-0069): codes, names of code and tables, counts and
 * ids. Never values: a database message quotes the row it refused, with names, amounts and ЕГН.
 */
export type LogFields = Record<string, string | number | boolean | null>;

const NAME = /^[A-Za-z_$][\w$.-]{0,79}$/;
const named = (v: unknown): string | undefined =>
  typeof v === 'string' && NAME.test(v) && !/\d{6}/.test(v) ? v : undefined;

/** The type, the code and the place of an error. Its message is left out on purpose. */
export function describeError(err: unknown): LogFields {
  if (typeof err !== 'object' || err === null) return { error: typeof err };
  const e = err as Record<string, unknown>;
  const out: LogFields = { error: named(e.name) ?? 'Error' };
  // PostgreSQL SQLSTATE or a Node.js code; table and constraint are names from the schema.
  const code = typeof e.code === 'string' && /^\w{1,40}$/.test(e.code) ? e.code : undefined;
  if (code) out.code = code;
  for (const key of ['schema', 'table', 'constraint', 'routine'] as const) {
    const v = named(e[key]);
    if (v) out[key] = v;
  }
  if (typeof e.digest === 'string' && /^\d{1,12}(@\w+)?$/.test(e.digest)) out.digest = e.digest;
  const places = stackPlaces(e.stack, e.message);
  if (places.length) out.trace = places.join(' < ');
  const cause = e.cause;
  if (typeof cause === 'object' && cause !== null && cause !== err) {
    const c = cause as Record<string, unknown>;
    out.cause = named(c.code) ?? named(c.name) ?? 'Error';
  }
  return out;
}

/** The first places of a stack; the message, which may have several lines, is cut off first. */
function stackPlaces(stack: unknown, message: unknown): string[] {
  if (typeof stack !== 'string') return [];
  const start = typeof message === 'string' && message ? stack.indexOf(message) : -1;
  const frames = start >= 0 ? stack.slice(start + String(message).length) : stack;
  const places: string[] = [];
  for (const line of frames.split('\n')) {
    const m = /^\s+at (?:(?:async )?([\w$.<>[\] ]{1,80}) \()?(\S*?)([^\\/\s]+:\d+:\d+)\)?$/.exec(
      line,
    );
    if (!m) continue;
    places.push(m[1] ? `${m[1]} ${m[3] ?? ''}` : (m[3] ?? ''));
    if (places.length === 6) break;
  }
  return places;
}

// eslint-disable-next-line no-control-regex
const ANSI = /\u001b\[[\d;]*m/g;

/**
 * A line written by a library. Its own words are English; anything that can be a value goes:
 * Bulgarian text, quoted text, addresses, keys and every number of three digits or more.
 */
export function redactText(text: string): string {
  return (
    (text.split('\n')[0] ?? '')
      // Colours of a terminal and the time in front: our own line has the time.
      .replace(ANSI, '')
      .replace(/^\d{4}-\d\d-\d\dT[\d:.]+Z\s*/, '')
      .slice(0, 300)
      .replace(/[a-z][a-z0-9+.-]*:\/\/\S+/gi, '<url>')
      .replace(/[^\s@<>"']+@[^\s@<>"']+/g, '<email>')
      .replace(/"[^"]*"?|'[^']*'?|`[^`]*`?|\([^)]*=[^)]*\)?/g, '<value>')
      .replace(/[\w+/=-]{20,}/g, (t) => (/^[A-Z_]+$/.test(t) ? t : '<value>'))
      .replace(/\b[A-Z]{2}\d{2}[A-Z0-9 ]{8,}/g, '<value>')
      .replace(/\d(?:[\d\s.,]*\d)?/g, (n) => (n.replace(/\D/g, '').length >= 3 ? '<n>' : n))
      .replace(/[\u0400-\u04ff]+(?:[\s-]+[\u0400-\u04ff]+)*/g, '<text>')
      .trim()
  );
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** The address without what is after `?`; a part that is not a page name or an id becomes `*`. */
export function safePath(url: string): string {
  const path = url.split(/[?#]/, 1)[0] ?? '';
  return path
    .split('/')
    .slice(0, 12)
    .map((s) =>
      s === '' ||
      UUID.test(s) ||
      (/^[a-z][a-z0-9]{0,15}(-[a-z0-9]{1,15}){0,4}$/.test(s) && !/\d{3}/.test(s))
        ? s
        : '*',
    )
    .join('/');
}
