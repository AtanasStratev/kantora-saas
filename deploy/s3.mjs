// One signed request to an S3 storage (AWS Signature Version 4), without a library.
import { createHash, createHmac } from 'node:crypto';
import { request } from 'node:https';

const sha = (data) => createHash('sha256').update(data).digest('hex');
const mac = (key, data) => createHmac('sha256', key).update(data).digest();

/** The headers of a request. `now` and the names of the headers follow the rules of the signature. */
export function sign({ method, host, path, region, key, secret, body, now = new Date() }) {
  const time = now.toISOString().replace(/[-:]|\.\d{3}/g, '');
  const day = time.slice(0, 8);
  const headers = { host, 'x-amz-content-sha256': sha(body), 'x-amz-date': time };
  const names = Object.keys(headers).sort();
  const canonical = [
    method,
    path.split('/').map(encodeURIComponent).join('/'),
    '',
    ...names.map((n) => `${n}:${headers[n]}`),
    '',
    names.join(';'),
    headers['x-amz-content-sha256'],
  ].join('\n');
  const scope = `${day}/${region}/s3/aws4_request`;
  const toSign = ['AWS4-HMAC-SHA256', time, scope, sha(canonical)].join('\n');
  const signing = [day, region, 's3', 'aws4_request'].reduce(mac, `AWS4${secret}`);
  const signature = createHmac('sha256', signing).update(toSign).digest('hex');
  return {
    ...headers,
    authorization: `AWS4-HMAC-SHA256 Credential=${key}/${scope}, SignedHeaders=${names.join(';')}, Signature=${signature}`,
  };
}

export function put(at, path, body) {
  const [hostname, port] = at.endpoint.split(':');
  const full = `/${at.bucket}/${path}`;
  return new Promise((resolve, reject) => {
    const r = request(
      {
        hostname,
        port: port ?? 443,
        method: 'PUT',
        path: full,
        ca: at.ca,
        timeout: 60_000,
        headers: {
          ...sign({ ...at, method: 'PUT', host: at.endpoint, path: full, body }),
          'content-length': body.length,
        },
      },
      (res) => {
        res.resume();
        res.on('end', () =>
          res.statusCode === 200 ? resolve() : reject(new Error(`Storage: ${res.statusCode}`)),
        );
      },
    );
    r.on('timeout', () => r.destroy(new Error('Storage: no answer')));
    r.on('error', reject);
    r.end(body);
  });
}
