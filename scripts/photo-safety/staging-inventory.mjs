import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { createCipheriv, randomBytes } from 'node:crypto';
import { writeFileSync } from 'node:fs';

// 固定 SELECT のみ。キーは内部で使い、画面やログへ出さない。
export const SQL = `SELECT p.id,p.r2_key,p.review_r2_key,p.public_r2_key,p.review_image_url,p.public_image_url,
 (SELECT COUNT(*) FROM media_file_scans s WHERE s.subject_kind='photo' AND s.subject_id=p.id AND s.line_account_id=p.line_account_id) AS scans,
 (SELECT COUNT(*) FROM media_file_scans s WHERE s.subject_kind='photo' AND s.subject_id=p.id AND s.line_account_id=p.line_account_id AND s.status='clean') AS clean,
 (SELECT COUNT(*) FROM media_file_scans s WHERE s.subject_kind='photo' AND s.subject_id=p.id AND s.line_account_id=p.line_account_id AND s.status='pending') AS pending,
 (SELECT COUNT(*) FROM media_file_scans s WHERE s.subject_kind='photo' AND s.subject_id=p.id AND s.line_account_id=p.line_account_id AND s.status IN ('rejected','quarantined')) AS blocked
 FROM nen_photo_submissions p`;

function legacyKey(url) {
 if (!url || typeof url !== 'string') return null;
 try {
  const parsed = new URL(url);
  if (parsed.protocol !== 'https:' || parsed.search || parsed.hash || parsed.pathname.includes('%')) return null;
  const match = /^\/images\/(nen-photo-(?:review|public)\/[^?#]+)$/.exec(parsed.pathname);
  return match && !match[1].includes('..') ? match[1] : null;
 } catch { return null; }
}
export function inventory(rows, head) {
 const result = [];
 for (const row of rows) {
  if (row.scans === 1 && row.clean === 1 && row.pending === 0 && row.blocked === 0) continue;
  if (typeof row.id !== 'string' || !row.id) throw new Error('invalid photo id');
  const versions = {};
  for (const [name, key, url] of [['original', row.r2_key, null], ['review', row.review_r2_key || legacyKey(row.review_image_url), row.review_image_url], ['public', row.public_r2_key || legacyKey(row.public_image_url), row.public_image_url]]) {
   versions[name] = key ? head(key) : url ? { unresolved: true } : null;
  }
  result.push({ id: row.id, scans: row.scans, clean: row.clean, pending: row.pending, blocked: row.blocked, versions });
 }
 return { count: result.length, photos: result };
}
export function parseCommandResult(name, r) {
 if (r.status !== 0) {
  if (name === 'aws' && /\(404\)|Not Found|NoSuchKey/.test(r.stderr || '')) return null;
  throw new Error(`${name} read failed`);
 }
 return JSON.parse(r.stdout);
}
function command(name, args) {
 const r = spawnSync(name, args, { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
 return parseCommandResult(name, r);
}
export function verifyControl(key, head) {
 if (!key || !head(key)) throw new Error('R2 control object unavailable');
}
export function objectHeadArgs(endpoint, key) {
 return ['--endpoint-url',endpoint,'s3api','head-object','--bucket','nen-line-stg-images',`--key=${key}`,'--output','json'];
}
export function normalizeVersion(data) {
 if (typeof data.ETag !== 'string' || !Number.isSafeInteger(data.ContentLength)) throw new Error('R2 metadata unavailable');
 return { etag: data.ETag.replace(/^"|"$/g, ''), size: data.ContentLength };
}
export function encryptInventory(output, key, iv = randomBytes(12)) {
 if (key.length !== 32 || iv.length !== 12) throw new Error('inventory encryption key unavailable');
 const cipher = createCipheriv('aes-256-gcm', key, iv);
 const encrypted = Buffer.concat([cipher.update(JSON.stringify(output), 'utf8'), cipher.final()]);
 return Buffer.concat([iv, cipher.getAuthTag(), encrypted]);
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
 const response = await fetch(`https://api.cloudflare.com/client/v4/accounts/${process.env.CLOUDFLARE_ACCOUNT_ID}/d1/database/00bd7aca-950b-4d67-b865-fd7427b9c43f/query`, { method: 'POST', headers: { authorization: `Bearer ${process.env.CLOUDFLARE_API_TOKEN}`, 'content-type': 'application/json' }, body: JSON.stringify({ sql: SQL }) });
 if (!response.ok) throw new Error('D1 read failed');
 const body = await response.json();
 const rows = body?.result;
 if (body?.success !== true || !Array.isArray(rows) || rows.length !== 1 || rows[0].success !== true || !Array.isArray(rows[0].results)) throw new Error('D1 read failed');
 const endpoint = `https://${process.env.CLOUDFLARE_ACCOUNT_ID}.r2.cloudflarestorage.com`;
 const readObject = key => command('aws', objectHeadArgs(endpoint,key));
 const controlKey = process.env.PHOTO_INVENTORY_R2_CONTROL_KEY;
 verifyControl(controlKey, readObject);
 const output = inventory(rows[0].results, key => {
  const data = readObject(key);
  if (data === null) return { missing: true };
  return normalizeVersion(data);
 });
 const secret = Buffer.from(process.env.PHOTO_INVENTORY_ENCRYPTION_KEY || '', 'base64');
 if (secret.length !== 32) throw new Error('inventory encryption key unavailable');
 writeFileSync(`${process.env.RUNNER_TEMP}/photo-inventory.enc`, encryptInventory(output, secret), { mode: 0o600 });
 console.log(JSON.stringify({ count: output.count }));
}
