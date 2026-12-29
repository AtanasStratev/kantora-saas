// Starts a program with its secrets (ADR-0073). Each secret is a file named like the setting, in a
// volume that only this container has: they are not in the image, in `docker inspect` or in Git.
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const DIR = '/run/kantora';
for (const name of readdirSync(DIR)) {
  if (/^[A-Z][A-Z0-9_]*$/.test(name)) {
    process.env[name] = readFileSync(`${DIR}/${name}`, 'utf8').trim();
  }
}
const program = resolve(process.argv[2]);
process.argv.splice(1, 2, program);
await import(pathToFileURL(program).href);
