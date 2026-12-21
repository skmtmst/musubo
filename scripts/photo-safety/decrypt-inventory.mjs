import { createDecipheriv } from 'node:crypto';
import { readFileSync } from 'node:fs';

// 認証済み担当者のローカル端末で実行する。鍵は標準入力で受け取り、コマンド履歴に残さない。
const chunks = [];
for await (const chunk of process.stdin) chunks.push(chunk);
const key = Buffer.from(Buffer.concat(chunks).toString('utf8').trim(), 'base64');
const data = readFileSync(process.argv[2]);
if (key.length !== 32 || data.length < 28) throw new Error('invalid inventory or key');
const decipher = createDecipheriv('aes-256-gcm', key, data.subarray(0, 12));
decipher.setAuthTag(data.subarray(12, 28));
process.stdout.write(Buffer.concat([decipher.update(data.subarray(28)), decipher.final()]));
