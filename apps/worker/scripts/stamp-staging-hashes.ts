/**
 * 検証で配備する Worker に、組み立てた物の指紋（ハッシュ）を埋める。
 *
 * 公開用の組み立て（inject-version.ts）と同じ数え方を使う：
 * - worker：wrangler の dry-run が書き出す1ファイルの bundle（埋める前の1回目）
 * - admin：管理画面の組み立て結果（apps/web/out）
 * - liff：Worker が配る LIFF の組み立て結果（apps/worker/dist/client）
 *
 * 渡されなかった物・見つからない物は計算せず、今の値のままにする（作り話の値を入れない）。
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { injectVersion } from './inject-version.js';

export interface StagingHashPaths { worker?: string; admin?: string; liff?: string }
const KEYS = { worker: 'WORKER_HASH', admin: 'ADMIN_HASH', liff: 'LIFF_HASH' } as const;

export function stampStagingHashes(root: string, paths: StagingHashPaths) {
  const file = resolve(root, 'apps/worker/src/release-version.ts');
  let source = readFileSync(file, 'utf8');
  const stamped: Partial<Record<keyof typeof KEYS, string>> = {};
  for (const [part, key] of Object.entries(KEYS) as [keyof typeof KEYS, string][]) {
    const path = paths[part];
    if (!path || !existsSync(path)) continue;
    const hash = injectVersion.hashArtifact(part, path);
    const next = source.replace(new RegExp(`export const ${key} = [^;]+;`), () => `export const ${key} = ${JSON.stringify(hash)};`);
    if (next === source && !source.includes(`export const ${key} = ${JSON.stringify(hash)};`)) throw new Error(`版の定数がありません: ${key}`);
    source = next;
    stamped[part] = hash;
  }
  writeFileSync(file, source);
  return stamped;
}

function option(args: string[], name: string): string | undefined {
  const at = args.indexOf(`--${name}`);
  return at >= 0 && args[at + 1] ? resolve(args[at + 1]!) : undefined;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const root = resolve(args[0] ?? '.');
  console.log(JSON.stringify(stampStagingHashes(root, { worker: option(args, 'worker'), admin: option(args, 'admin'), liff: option(args, 'liff') })));
}
