// From a place in the log of the server to a line of the source (ADR-0077):
//   node scripts/where.mjs <version> '<value of "trace">'
// The maps of each version are kept in release-maps/ when it is sent (deploy/ship.sh); they are not on
// the server. MAPS=<directory> looks in another place, for example apps/web/.next/server.
import { readdirSync, readFileSync } from 'node:fs';
import { SourceMap } from 'node:module';
import { basename, join } from 'node:path';

const [version, trace] = process.argv.slice(2);
if (!trace) {
  console.error(`Usage: node scripts/where.mjs <version> '<trace>'`);
  process.exit(2);
}
const dir = process.env.MAPS ?? join('release-maps', version);
const maps = new Map(
  readdirSync(dir, { recursive: true })
    .filter((f) => f.endsWith('.map'))
    .map((f) => [basename(f, '.map'), join(dir, f)]),
);
for (const place of trace.split(' < ')) {
  const [, file, line, column] = /([^\s]+):(\d+):(\d+)$/.exec(place) ?? [];
  const map = maps.get(file);
  let found = '(not ours)';
  if (map) {
    const at = new SourceMap(JSON.parse(readFileSync(map, 'utf8'))).findEntry(
      +line - 1,
      +column - 1,
    );
    found = at.originalSource
      ? `${decodeURIComponent(at.originalSource).replace(/^.*?((?:apps|packages|node_modules)\/)/, '$1')}:${at.originalLine + 1}`
      : '(no source)';
  }
  console.log(`${place}\n    ${found}`);
}
