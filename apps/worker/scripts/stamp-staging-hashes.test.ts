import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { injectVersion } from './inject-version.js';
import { stampStagingHashes } from './stamp-staging-hashes.js';

const ZERO = 'sha256:' + '0'.repeat(64);
const roots: string[] = [];
afterEach(() => { roots.splice(0).forEach(root => rmSync(root, { recursive: true, force: true })); });
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'staging-hashes-'));
  roots.push(root);
  mkdirSync(join(root, 'apps/worker/src'), { recursive: true });
  writeFileSync(join(root, 'apps/worker/src/release-version.ts'), readFileSync(new URL('../src/release-version.ts', import.meta.url)));
  mkdirSync(join(root, 'bundle'));
  writeFileSync(join(root, 'bundle/index.js'), 'export default {}');
  mkdirSync(join(root, 'admin/_next'), { recursive: true });
  writeFileSync(join(root, 'admin/index.html'), '<html></html>');
  writeFileSync(join(root, 'admin/_next/app.js'), 'console.log(1)');
  mkdirSync(join(root, 'client'));
  writeFileSync(join(root, 'client/liff.html'), '<html>liff</html>');
  return root;
}
const constant = (source: string, key: string) => new RegExp(`export const ${key} = ["']([^"']+)["'];`).exec(source)?.[1];

it('組み立てた3つの物の指紋を公開用と同じ数え方で埋める', () => {
  const root = fixture();
  const stamped = stampStagingHashes(root, { worker: join(root, 'bundle/index.js'), admin: join(root, 'admin'), liff: join(root, 'client') });
  const source = readFileSync(join(root, 'apps/worker/src/release-version.ts'), 'utf8');
  expect(constant(source, 'WORKER_HASH')).toBe(injectVersion.hashFile(join(root, 'bundle/index.js')));
  expect(constant(source, 'ADMIN_HASH')).toBe(injectVersion.hashDirectory(join(root, 'admin')));
  expect(constant(source, 'LIFF_HASH')).toBe(injectVersion.hashDirectory(join(root, 'client')));
  expect(Object.values(stamped).every(hash => /^sha256:[0-9a-f]{64}$/.test(hash!) && hash !== ZERO)).toBe(true);
});

it('渡されない物・見つからない物は計算せず、今の値のままにする', () => {
  const root = fixture();
  const stamped = stampStagingHashes(root, { worker: join(root, 'bundle/index.js'), admin: join(root, 'missing') });
  const source = readFileSync(join(root, 'apps/worker/src/release-version.ts'), 'utf8');
  expect(Object.keys(stamped)).toEqual(['worker']);
  expect(constant(source, 'ADMIN_HASH')).toBe(ZERO);
  expect(constant(source, 'LIFF_HASH')).toBe(ZERO);
});

it('版の定数が無いファイルには書かない', () => {
  const root = fixture();
  const path = join(root, 'apps/worker/src/release-version.ts');
  writeFileSync(path, 'export const BUNDLE_VERSION = "x";\n');
  expect(() => stampStagingHashes(root, { worker: join(root, 'bundle/index.js') })).toThrow('版の定数がありません');
});
