// Puts what comes on the input into the storage of the other region:  offsite-log.mjs <name>
import { buffer } from 'node:stream/consumers';
import { put } from './s3.mjs';

const e = process.env;
if (!e.S3_KEY) {
  console.error('The other region is not set up (offsite.sh).');
  process.exit(1);
}
const body = await buffer(process.stdin);
await put(
  {
    endpoint: e.S3_ENDPOINT,
    region: e.S3_REGION,
    bucket: e.S3_BUCKET,
    key: e.S3_KEY,
    secret: e.S3_SECRET,
    ca: e.S3_CA,
  },
  process.argv[2],
  body,
).catch((err) => {
  console.error(err instanceof Error ? err.message : 'Storage: error');
  process.exit(1);
});
