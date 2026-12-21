import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { NAMES, STAGING_COUNT_TOKEN_MIN_LENGTH } from './approval-notifications-staging-readonly.mjs';
const VALID_TOKEN = 'a1b2c3d4e5f6g7h8i9j0k1l2m3n4o5p6';
test('workflow uses staging secret and no Cloudflare DB token', () => {
  const wf = readFileSync(new URL('../../.github/workflows/approval-notifications-staging-readonly.yml', import.meta.url), 'utf8');
  assert.match(wf, /environment: staging/);
  assert.match(wf, /github\.repository == 'skmtmst\/musubo'/);
  assert.match(wf, /github\.ref == 'refs\/heads\/codex\/development'/);
  assert.match(wf, /workflow_dispatch:/);
  assert.match(wf, /persist-credentials: false/);
  assert.match(wf, /secrets\.STAGING_COUNT_TOKEN/);
  assert.doesNotMatch(wf, /PHOTO_INVENTORY_D1_READ_TOKEN|CLOUDFLARE_API_TOKEN|CF_ACCOUNT_ID/);
  assert.equal(new Set(NAMES).size, 22);
});

test('client sends token only to fixed staging endpoint and writes only counts', async () => {
  const { run } = await import('./approval-notifications-staging-readonly.mjs');
  const { mkdtempSync, readFileSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const dir = mkdtempSync(join(tmpdir(), 'staging-counts-'));
  const oldFetch = globalThis.fetch, oldToken = process.env.STAGING_COUNT_TOKEN, oldSummary = process.env.GITHUB_STEP_SUMMARY;
  const paths = [];
  try {
    process.env.STAGING_COUNT_TOKEN = VALID_TOKEN;
    process.env.GITHUB_STEP_SUMMARY = join(dir, 'summary');
    globalThis.fetch = async (url, options) => {
      paths.push(url);
      assert.equal(options.headers.authorization, `Bearer ${VALID_TOKEN}`);
      assert.equal(options.redirect, 'error');
      return { ok: true, json: async () => ({ name: url.split('/').at(-1), count: 3, countedAt: '2026-12-02T00:00:00Z', database: 'nen-line-stg', id: 'private-id' }) };
    };
    await run();
    assert.deepEqual(paths, NAMES.map(name => `https://stg-api.musubo.jp/internal/staging-counts/${name}`));
    assert.match(readFileSync(process.env.GITHUB_STEP_SUMMARY, 'utf8'), /本番の件数ではありません/);
    assert.doesNotMatch(readFileSync(process.env.GITHUB_STEP_SUMMARY, 'utf8'), new RegExp(`private-id|${VALID_TOKEN}`));
    globalThis.fetch = async () => ({ ok: true, json: async () => ({ name: NAMES[0], count: '3', countedAt: 'invalid', database: 'production' }) });
    await assert.rejects(run(), /invalid_result/);
  } finally {
    globalThis.fetch = oldFetch;
    for (const [key, value] of [['STAGING_COUNT_TOKEN', oldToken], ['GITHUB_STEP_SUMMARY', oldSummary]]) value === undefined ? delete process.env[key] : process.env[key] = value;
    rmSync(dir, { recursive: true, force: true });
  }
});

test('fails closed before network without a key, and rejects each malformed response', async () => {
  const { run } = await import('./approval-notifications-staging-readonly.mjs');
  const oldFetch = globalThis.fetch, oldToken = process.env.STAGING_COUNT_TOKEN, oldSummary = process.env.GITHUB_STEP_SUMMARY;
  let calls = 0;
  try {
    delete process.env.STAGING_COUNT_TOKEN;
    process.env.GITHUB_STEP_SUMMARY = '/unused';
    globalThis.fetch = async () => { calls++; throw new Error('should not fetch'); };
    await assert.rejects(run(), /missing_configuration/);
    for (const shortToken of ['', 'short-token', 'a'.repeat(STAGING_COUNT_TOKEN_MIN_LENGTH - 1), ' '.repeat(STAGING_COUNT_TOKEN_MIN_LENGTH), ` ${VALID_TOKEN}`]) {
      process.env.STAGING_COUNT_TOKEN = shortToken;
      await assert.rejects(run(), shortToken === '' ? /missing_configuration/ : /invalid_configuration/);
    }
    assert.equal(calls, 0);
    process.env.STAGING_COUNT_TOKEN = VALID_TOKEN;
    const valid = { name: NAMES[0], count: 3, countedAt: '2026-12-02T00:00:00Z', database: 'nen-line-stg' };
    for (const response of [
      { ok: true, json: async () => ({ ...valid, name: 'wrong' }) },
      { ok: true, json: async () => ({ ...valid, database: 'production' }) },
      { ok: true, json: async () => ({ ...valid, count: -1 }) },
      { ok: false },
    ]) {
      globalThis.fetch = async () => response;
      await assert.rejects(run(), /invalid_result|request_failed/);
    }
  } finally {
    globalThis.fetch = oldFetch;
    for (const [key, value] of [['STAGING_COUNT_TOKEN', oldToken], ['GITHUB_STEP_SUMMARY', oldSummary]]) value === undefined ? delete process.env[key] : process.env[key] = value;
  }
});

test('failure output does not expose secret or URL', async () => {
  const { spawnSync } = await import('node:child_process');
  const { fileURLToPath } = await import('node:url');
  const script = fileURLToPath(new URL('./approval-notifications-staging-readonly.mjs', import.meta.url));
  const setup = `globalThis.fetch = async () => { throw new Error('test-private-secret https://private.example/secret'); };`;
  const preloader = `data:text/javascript,${encodeURIComponent(setup)}`;
  const result = spawnSync(process.execPath, ['--import', preloader, script], { encoding: 'utf8', env: { ...process.env, STAGING_COUNT_TOKEN: VALID_TOKEN, GITHUB_STEP_SUMMARY: '/unused' } });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /集計に失敗しました/);
  assert.doesNotMatch(result.stdout + result.stderr, new RegExp(`test-private-secret|${VALID_TOKEN}|https?:\\/\\/`));
});
