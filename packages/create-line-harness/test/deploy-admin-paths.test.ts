import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deployAdmin } from '../src/steps/deploy-admin.js';
import { wrangler } from '../src/lib/wrangler.js';

const paths = vi.hoisted(() => ({ tmp: '' }));
vi.mock('node:os', async original => {
  const real = await original<typeof import('node:os')>();
  return { ...real, tmpdir: () => paths.tmp || real.tmpdir() };
});
vi.mock('../src/lib/wrangler.js', () => ({ wrangler: vi.fn(), WranglerError: class extends Error {} }));
vi.mock('@clack/prompts', () => ({ spinner: () => ({ start: vi.fn(), stop: vi.fn() }),
  log: { warn: vi.fn(), error: vi.fn(), success: vi.fn(), info: vi.fn() } }));
let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'safe-admin-test-')); paths.tmp = root;
  vi.mocked(wrangler).mockReset().mockResolvedValue('https://fixture.pages.dev');
});
afterEach(() => { paths.tmp = ''; rmSync(root, { recursive: true, force: true }); });
const deploy = (files: Map<string, Buffer>) => deployAdmin({ repoDir: root,
  workerUrl: 'https://worker.example', projectName: 'fixture', adminFiles: files });

it.each(['../escape.txt', 'nested/../../escape.txt', '/absolute.txt', 'C:escape.txt', 'dir\\escape.txt'])
('アーカイブを経由しない入力でも範囲外の名前を拒否する: %s', async path => {
  await expect(deploy(new Map([['safe.html', Buffer.from('safe')], [path, Buffer.from('unsafe')]]))).rejects.toThrow(/path/i);
  expect(wrangler).not.toHaveBeenCalled();
  expect(existsSync(join(root, 'escape.txt'))).toBe(false);
  expect(readdirSync(root)).toEqual([]);
});

it('通常ファイルを展開して置換し、完了後は一時フォルダを片付ける（通信なし）', async () => {
  vi.mocked(wrangler).mockImplementation(async args => {
    if (args[0] === 'pages' && args[1] === 'deploy') {
      expect(readFileSync(join(args[2], '_next/a.js'), 'utf8')).toBe('https://worker.example/api');
    }
    return 'https://fixture.pages.dev';
  });
  await deploy(new Map([['_next/a.js', Buffer.from('https://__LH_WORKER_URL__/api')]]));
  expect(wrangler).toHaveBeenCalled();
  expect(readdirSync(root)).toEqual([]);
});
