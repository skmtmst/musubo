import { expect, it } from 'vitest';
import { pack } from 'tar-stream';
import { createGzip } from 'node:zlib';
import { parseBundleStream } from '../src/bundle.js';

function archive(name: string) {
  const tar = pack();
  tar.entry({ name }, Buffer.from('fixture'));
  tar.finalize();
  return tar.pipe(createGzip());
}

it.each(['admin/../../escape.txt', 'admin/../escape.txt', './admin/../../escape.txt',
  'admin//escape.txt', 'admin/./escape.txt', 'admin/dir/../escape.txt', 'admin/dir\\escape.txt',
  '/admin/escape.txt', 'C:/admin/escape.txt', 'admin/C:escape.txt',
  'liff/../../escape.txt', 'worker-assets/../../escape.txt', 'migrations/../../escape.sql',
  'admin/.. /escape.txt', 'admin/dir./escape.txt'])
('危険なアーカイブのファイル名を拒否する: %s', async name => {
  await expect(parseBundleStream(archive(name))).rejects.toThrow(/path/i);
});

it('通常のネストと既存の先頭 ./ を保つ', async () => {
  const parsed = await parseBundleStream(archive('./admin/_next/static/chunk.js'));
  expect(parsed.adminFiles.get('_next/static/chunk.js')?.toString()).toBe('fixture');
});
