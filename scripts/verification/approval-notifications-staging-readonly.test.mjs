import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { SQL, FIELDS, counts } from './approval-notifications-staging-readonly.mjs';

test('fixed SQL is the reviewed SELECT-only SQL', () => {
  assert.deepEqual(SQL.map(s => createHash('sha256').update(s).digest('hex')), [
    '467e43839648cb84654944a338f8df1a2bbe79f361e014eea9080e05d5a3e378',
    '5db9842c114248e27d7567eb27bfbd1dcffa31fa27ecc1d54f3fc3f830172c4b',
  ]);
  for (const sql of SQL) {
    assert.match(sql, /^WITH\s/i);
    assert.doesNotMatch(sql.replace(/'[^']*'/g, "''"), /\b(INSERT|UPDATE|DELETE|DROP|ALTER|PRAGMA|REPLACE|CREATE|ATTACH|DETACH|VACUUM|REINDEX|ANALYZE)\b/i);
    assert.equal((sql.match(/;/g) || []).length, 1);
  }
});
test('only numeric counts are emitted, never personal data or account IDs', () => {
  for (const fields of FIELDS) {
    const row = Object.fromEntries(fields.map(field => [field, 1]));
    Object.assign(row, { name: 'private', email: 'private', line_user_id: 'private', body: 'private', metadata: 'private', line_account_id: 'private' });
    assert.deepEqual(counts([row], fields), [Object.fromEntries(fields.map(field => [field, 1]))]);
    assert.throws(() => counts([{ ...row, [fields[0]]: 'private' }], fields));
  }
});

test('classification and anonymous account labels are validated', async () => {
  const { formatRows } = await import('./approval-notifications-staging-readonly.mjs');
  const row = { line_account_id: 'secret-id', role: 'owner', access_level: 'full', has_broadcast_approve: 0, quarantined_notification_count: 2, quarantined_center_visible_count: 1, visible_staff_count: 1, staff_with_read_count: 0, name: 'private' };
  const result = formatRows([row, { ...row, role: 'staff' }], 1);
  assert.equal(result[0].account, 'account_1');
  assert.equal(result[1].account, 'account_1');
  assert.equal(result[0].role, 'owner');
  assert.doesNotMatch(JSON.stringify(result), /secret-id|private/);
  assert.throws(() => formatRows([{ ...row, role: 'private' }], 1));
  const first = { target_scope: 'quarantined_unknown_approval', classification_reason: 'broadcast_not_found', notification_count: 1, center_visible_count: 1, affected_account_count: 1, read_record_count: 0 };
  assert.equal(formatRows([first], 0)[0].classification_reason, 'broadcast_not_found');
  assert.throws(() => formatRows([{ ...first, classification_reason: 'private' }], 0));
});


test('workflow is restricted to the reviewed staging-only configuration', async () => {
  const { readFileSync } = await import('node:fs');
  const workflow = readFileSync(new URL('../../.github/workflows/approval-notifications-staging-readonly.yml', import.meta.url), 'utf8');
  // Detect any changes to the reviewed workflow configuration.
  assert.equal(createHash('sha256').update(workflow).digest('hex'), 'e709a203cfb40b5cd191964e445287ab8f73869131d048047fc6a7af62eb619f');
});

test('the query uses the literal staging database and never production', async () => {
  const { readFileSync } = await import('node:fs');
  const staging = readFileSync(new URL('../../apps/worker/wrangler.staging.toml', import.meta.url), 'utf8').match(/^database_id\s*=\s*"([^"]+)"/m)[1];
  const production = readFileSync(new URL('../../apps/worker/wrangler.toml', import.meta.url), 'utf8').match(/^database_id\s*=\s*"([^"]+)"/m)[1];
  const { mkdtempSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { run } = await import('./approval-notifications-staging-readonly.mjs');
  const dir = mkdtempSync(join(tmpdir(), 'approval-url-'));
  const names = ['CLOUDFLARE_ACCOUNT_ID', 'CLOUDFLARE_API_TOKEN', 'GITHUB_STEP_SUMMARY'];
  const saved = Object.fromEntries(names.map(name => [name, process.env[name]]));
  const previousFetch = globalThis.fetch;
  const urls = [];
  const environment = process.env;
  const accessed = new Set();
  try {
    Object.assign(process.env, { CLOUDFLARE_ACCOUNT_ID: 'test-account', CLOUDFLARE_API_TOKEN: 'test-token', GITHUB_STEP_SUMMARY: join(dir, 'summary') });
    process.env = new Proxy(environment, { get(target, key) { if (typeof key === 'string') accessed.add(key); return target[key]; } });
    globalThis.fetch = async (url, options) => { urls.push(url); assert.equal(options.method, 'POST'); assert.equal(options.headers.authorization, 'Bearer test-token'); return { ok: true, json: async () => ({ success: true, result: [{ success: true, results: [] }] }) }; };
    await run();
    assert.notEqual(staging, production);
    assert.deepEqual([...accessed].sort(), [...names].sort());
    assert.deepEqual(urls, SQL.map(() => `https://api.cloudflare.com/client/v4/accounts/test-account/d1/database/${staging}/query`));
  } finally {
    globalThis.fetch = previousFetch;
    process.env = environment;
    for (const name of names) saved[name] === undefined ? delete process.env[name] : process.env[name] = saved[name];
    rmSync(dir, { recursive: true, force: true });
  }
});

test('invalid classifications and account IDs are rejected', async () => {
  const { formatRows } = await import('./approval-notifications-staging-readonly.mjs');
  const first = { target_scope: 'broadcast_approvers', classification_reason: 'context_manual', notification_count: 1, center_visible_count: 1, affected_account_count: 1, read_record_count: 0 };
  const second = { line_account_id: 'id', role: 'staff', access_level: 'full', has_broadcast_approve: 1, quarantined_notification_count: 1, quarantined_center_visible_count: 1, visible_staff_count: 1, staff_with_read_count: 0 };
  for (const [row, index, key, value] of [[first, 0, 'target_scope', 'private'], [second, 1, 'access_level', 'private'], [second, 1, 'has_broadcast_approve', 2], [second, 1, 'line_account_id', '']]) {
    assert.throws(() => formatRows([{ ...row, [key]: value }], index), { message: 'invalid_result' });
  }
  assert.throws(() => counts([{ count: -1 }], ['count']), { message: 'invalid_result' });
});

test('missing environment variables fail before fetch with a fixed code', async () => {
  const { run } = await import('./approval-notifications-staging-readonly.mjs');
  const names = ['CLOUDFLARE_ACCOUNT_ID', 'CLOUDFLARE_API_TOKEN', 'GITHUB_STEP_SUMMARY'];
  const saved = Object.fromEntries(names.map(name => [name, process.env[name]]));
  const previousFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => { calls++; throw Error('unexpected fetch'); };
  try {
    for (const name of names) {
      for (const item of names) process.env[item] = 'present';
      for (const value of [undefined, '  ']) {
        if (value === undefined) delete process.env[name]; else process.env[name] = value;
        await assert.rejects(run(), { message: `missing_${name.toLowerCase()}` });
        assert.equal(calls, 0);
      }
    }
  } finally {
    globalThis.fetch = previousFetch;
    for (const name of names) saved[name] === undefined ? delete process.env[name] : process.env[name] = saved[name];
  }
});

test('failure output never exposes raw error, token or URL; summary contains warning', async () => {
  const { spawnSync } = await import('node:child_process');
  const { mkdtempSync, readFileSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const dir = mkdtempSync(join(tmpdir(), 'approval-test-'));
  try {
    const script = new URL('./approval-notifications-staging-readonly.mjs', import.meta.url).href;
    const env = { ...process.env, CLOUDFLARE_ACCOUNT_ID: 'account-secret', CLOUDFLARE_API_TOKEN: 'token-secret', GITHUB_STEP_SUMMARY: join(dir, 'summary') };
    const failed = spawnSync(process.execPath, ['--input-type=module', '-e', `globalThis.fetch = async () => { throw new Error('raw-secret https://example.invalid/token-secret'); }; process.argv[1] = (await import('node:url')).fileURLToPath(${JSON.stringify(script)}); await import(${JSON.stringify(script)});`], { env, encoding: 'utf8' });
    assert.equal(failed.status, 1);
    assert.equal(failed.stderr.trim(), '集計に失敗しました: read_failed');
    assert.equal(failed.stdout, '');
    for (const [response, code] of [
      ["{ ok: false, status: 500 }", 'http_500'],
      ["{ ok: true, json: async () => ({ success: false, errors: ['token-secret https://private.invalid'] }) }", 'd1_error'],
      ["{ ok: true, json: async () => ({ success: true, result: [{}, {}] }) }", 'd1_error'],
    ]) {
      const result = spawnSync(process.execPath, ['--input-type=module', '-e', `globalThis.fetch = async () => (${response}); process.argv[1] = (await import('node:url')).fileURLToPath(${JSON.stringify(script)}); await import(${JSON.stringify(script)});`], { env, encoding: 'utf8' });
      assert.equal(result.status, 1);
      assert.equal(result.stderr.trim(), `集計に失敗しました: ${code}`);
      assert.equal(result.stdout, '');
    }
    const success = spawnSync(process.execPath, ['--input-type=module', '-e', `let i = 0; const rows = [[{ target_scope: 'broadcast_approvers', classification_reason: 'context_manual', notification_count: 1, center_visible_count: 1, affected_account_count: 1, read_record_count: 0 }], [{ line_account_id: 'private-id', role: 'staff', access_level: 'full', has_broadcast_approve: 1, quarantined_notification_count: 1, quarantined_center_visible_count: 1, visible_staff_count: 1, staff_with_read_count: 0 }]]; globalThis.fetch = async () => ({ ok: true, json: async () => ({ success: true, result: [{ success: true, results: rows[i++] }] }) }); const { run } = await import(${JSON.stringify(script)}); await run();`], { env, encoding: 'utf8' });
    assert.equal(success.status, 0, success.stderr);
    const summary = readFileSync(env.GITHUB_STEP_SUMMARY, 'utf8');
    assert.match(summary, /本番の影響件数ではありません/);
    assert.match(summary, /account_1/);
    assert.doesNotMatch(summary, /private-id|account-secret|token-secret/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
