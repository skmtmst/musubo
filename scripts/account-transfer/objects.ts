import { createHash, createHmac } from 'node:crypto';
import { cloudflare, requireValue } from '../deploy/production/common.js';

const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');
const hmac = (key: string | Buffer, value: string) => createHmac('sha256', key).update(value).digest();
const encodePath = (value: string) => value.split('/').map(part => encodeURIComponent(part)
  .replace(/[!'()*]/g, character => `%${character.charCodeAt(0).toString(16).toUpperCase()}`)).join('/');

export type CopyResult = 'copied' | 'missing';

/**
 * R2 の中で直接写す。種類（Content-Type）と、添付を開くときに照合する付帯情報が一緒に写る。
 * S3 互換の鍵は、CloudflareのAPIトークンの番号とそのハッシュから決まる。新しい鍵は作らない。
 */
export async function copyObject(key: string, buckets: { source: string; target: string }, credentials: { account: string; id: string; secret: string },
  now = new Date(), fetcher: typeof fetch = fetch): Promise<CopyResult> {
  const host = `${credentials.account}.r2.cloudflarestorage.com`;
  const path = `/${buckets.target}/${encodePath(key)}`;
  const stamp = now.toISOString().replace(/[-:]|\.\d{3}/g, ''), day = stamp.slice(0, 8);
  const headers: Record<string, string> = {
    host, 'x-amz-content-sha256': sha256(''), 'x-amz-copy-source': `/${buckets.source}/${encodePath(key)}`, 'x-amz-date': stamp,
  };
  const names = Object.keys(headers).sort();
  const canonical = ['PUT', path, '', ...names.map(name => `${name}:${headers[name]}`), '', names.join(';'), sha256('')].join('\n');
  const scope = `${day}/auto/s3/aws4_request`;
  const signing = ['auto', 's3', 'aws4_request'].reduce<Buffer>((secret, part) => hmac(secret, part), hmac(`AWS4${credentials.secret}`, day));
  const signature = createHmac('sha256', signing).update(['AWS4-HMAC-SHA256', stamp, scope, sha256(canonical)].join('\n')).digest('hex');
  const { host: _host, ...sent } = headers;
  const response = await fetcher(`https://${host}${path}`, {
    method: 'PUT', redirect: 'error', signal: AbortSignal.timeout(60_000),
    headers: { ...sent, Authorization: `AWS4-HMAC-SHA256 Credential=${credentials.id}/${scope}, SignedHeaders=${names.join(';')}, Signature=${signature}` },
  });
  const body = await response.text();
  if (response.status === 404 && /<Code>NoSuchKey<\/Code>/.test(body)) return 'missing';
  // 通信や権限の失敗を「見つからない」と数えない。S3 は 200 の本文で失敗を返すことがある。
  if (!response.ok || /<Error>/.test(body)) throw new Error(`object_copy_failed_${response.status}`);
  return 'copied';
}

export async function objectCredentials(): Promise<{ account: string; id: string; secret: string }> {
  const account = requireValue(process.env.CLOUDFLARE_ACCOUNT_ID);
  const token = requireValue(process.env.CLOUDFLARE_API_TOKEN);
  // アカウントのトークンでなければ、利用者のトークンとして番号を確かめる。
  const verified = await cloudflare('tokens/verify').catch(async () => {
    const response = await fetch('https://api.cloudflare.com/client/v4/user/tokens/verify', { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(15_000) });
    if (!response.ok) throw new Error('token_verify_failed');
    return (await response.json() as { result: unknown }).result;
  }) as { id?: string };
  return { account, id: requireValue(verified.id), secret: sha256(token) };
}
