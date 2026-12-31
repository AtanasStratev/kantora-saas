// Reads what watch.sh collected and prints one line for each check: name, ok or fail, text (base64).
import { text } from 'node:stream/consumers';
import { judge } from './watch-rules.mjs';

for (const [name, problems] of Object.entries(judge(await text(process.stdin)))) {
  const say = problems.length ? problems.join('\n') : 'Няма забележки.';
  console.log(`${name} ${problems.length ? 'fail' : 'ok'} ${Buffer.from(say).toString('base64')}`);
}
