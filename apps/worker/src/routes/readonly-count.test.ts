import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import {
  COUNT_SQL,
  STAGING_COUNT_TOKEN_MIN_LENGTH,
  assertStagingCountStartupConfig,
  isStagingCountEnabled,
  isValidStagingCountToken,
  readonlyCount,
} from './readonly-count.js';
import workerEntry from '../index.js';

const dbid = '00bd7aca-950b-4d67-b865-fd7427b9c43f';
const validToken = 'a1b2c3d4e5f6g7h8i9j0k1l2m3n4o5p6';
const url = '/internal/staging-counts/approval_notifications';
function env(overrides?: {
  DEPLOY_ENV?: string;
  D1_DATABASE_ID?: string;
  STAGING_COUNT_ENABLED?: string;
  STAGING_COUNT_TOKEN?: string;
}) {
  const first = vi.fn().mockResolvedValue({ count: 3 });
  const prepare = vi.fn(() => ({ first }));
  const token = overrides && 'STAGING_COUNT_TOKEN' in overrides ? overrides.STAGING_COUNT_TOKEN : validToken;
  const enabled = overrides && 'STAGING_COUNT_ENABLED' in overrides ? overrides.STAGING_COUNT_ENABLED : 'true';
  return {
    DEPLOY_ENV: overrides?.DEPLOY_ENV ?? 'staging',
    D1_DATABASE_ID: overrides?.D1_DATABASE_ID ?? dbid,
    STAGING_COUNT_ENABLED: enabled,
    STAGING_COUNT_TOKEN: token,
    DB: { prepare },
    first,
  };
}
const request = (path: string, environment: ReturnType<typeof env>, init?: RequestInit) => readonlyCount.request(path, init, environment as never);

describe('staging count boundary', () => {
  it('accepts only known fixed count queries and emits safe log fields', async () => {
    const e = env(), spy = vi.spyOn(console, 'info').mockImplementation(() => {});
    try {
      const r = await request(url, e, { headers: { authorization: `Bearer ${validToken}` } });
      expect(r.status).toBe(200);
      const body = await r.json();
      expect(body).toEqual({ name: 'approval_notifications', count: 3, countedAt: expect.any(String), database: 'nen-line-stg' });
      expect(e.DB.prepare).toHaveBeenCalledWith(COUNT_SQL.approval_notifications);
      const log = JSON.parse(String(spy.mock.calls[0][0]));
      expect(log).toEqual(expect.objectContaining({ timestamp: expect.any(String), code: 'staging_count.approval_notifications', count: 3, status: 200 }));
      expect(JSON.stringify(spy.mock.calls)).not.toContain(validToken);
    } finally { spy.mockRestore(); }
  });
  it('rejects missing and incorrect credentials and production without touching D1', async () => {
    const e = env();
    expect((await request(url, e)).status).toBe(401);
    expect((await request(url, e, { headers: { authorization: `Bearer ${'z'.repeat(32)}` } })).status).toBe(401);
    e.DEPLOY_ENV = 'production';
    expect((await request(url, e, { headers: { authorization: `Bearer ${validToken}` } })).status).toBe(404);
    e.DEPLOY_ENV = 'staging'; e.D1_DATABASE_ID = 'wrong';
    expect((await request(url, e, { headers: { authorization: `Bearer ${validToken}` } })).status).toBe(404);
    expect(e.DB.prepare).not.toHaveBeenCalled();
  });
  it('rejects SQL, body and arbitrary names without logging their contents', async () => {
    const e = env(), spy = vi.spyOn(console, 'info').mockImplementation(() => {});
    try {
      for (const [path, init] of [[url + '?sql=DELETE', {}], ['/internal/staging-counts/DELETE', {}], [url, { method: 'POST', body: 'secret-body' }]] as const) {
        expect((await request(path, e, { ...init, headers: { authorization: `Bearer ${validToken}` } })).status).toBe(404);
      }
      expect(e.DB.prepare).not.toHaveBeenCalled();
      expect(JSON.stringify(spy.mock.calls)).not.toMatch(new RegExp(`DELETE|secret-body|${validToken}`));
    } finally { spy.mockRestore(); }
  });
  it('uses only fixed read queries and binds staging to its distinct database', () => {
    for (const sql of Object.values(COUNT_SQL)) {
      expect(sql).toMatch(/SELECT COUNT\(/i);
      expect(sql.replace(/'[^']*'/g, "''")).not.toMatch(/\b(INSERT|UPDATE|DELETE|DROP|ALTER|PRAGMA|REPLACE|CREATE|ATTACH|DETACH)\b/i);
      expect(sql).not.toContain(';');
    }
    const staging = readFileSync('wrangler.staging.toml', 'utf8');
    const prod = readFileSync('wrangler.toml', 'utf8');
    const databaseForDB = (config: string) => config.split('[[d1_databases]]').slice(1).map(block => block.split(/\n\[/)[0]).find(block => /^binding\s*=\s*"DB"/m.test(block))?.match(/^database_id\s*=\s*"([^"]+)"/m)?.[1];
    expect(databaseForDB(staging)).toBe(dbid);
    expect(databaseForDB(prod)).toBeTruthy();
    expect(databaseForDB(prod)).not.toBe(dbid);
    const configuredId = (config: string) => config.match(/^D1_DATABASE_ID\s*=\s*"([^"]+)"/m)?.[1];
    expect(configuredId(staging)).toBe(databaseForDB(staging));
    expect(configuredId(prod)).toBeTruthy();
    expect(configuredId(prod)).not.toBe(dbid);
    expect(prod).not.toContain('STAGING_COUNT_TOKEN');
    expect(prod).not.toContain('STAGING_COUNT_ENABLED');
    expect(staging).not.toMatch(/^STAGING_COUNT_TOKEN\s*=/m);
    expect(staging).toMatch(/^STAGING_COUNT_ENABLED\s*=\s*"false"$/m);
  });

  it('rejects missing, short, or whitespace tokens at request time without touching D1', async () => {
    const invalidTokens = [
      undefined,
      '',
      'short-token',
      'a'.repeat(STAGING_COUNT_TOKEN_MIN_LENGTH - 1),
      ' '.repeat(STAGING_COUNT_TOKEN_MIN_LENGTH),
      ` ${validToken}`,
      `${validToken} `,
      `${validToken.slice(0, 16)}\n${validToken.slice(16)}`,
    ];
    const spy = vi.spyOn(console, 'info').mockImplementation(() => {});
    try {
      for (const token of invalidTokens) {
        expect(isValidStagingCountToken(token)).toBe(false);
        const e = env({ STAGING_COUNT_TOKEN: token });
        const canSendHeader = typeof token === 'string' && !/[\r\n]/.test(token);
        const headers = canSendHeader ? { authorization: `Bearer ${token}` } : { authorization: `Bearer ${validToken}` };
        const response = await request(url, e, { headers });
        expect(response.status).toBe(503);
        expect(e.DB.prepare).not.toHaveBeenCalled();
      }
      expect(JSON.stringify(spy.mock.calls)).not.toContain('short-token');
      expect(JSON.stringify(spy.mock.calls)).not.toContain(validToken);
    } finally { spy.mockRestore(); }
  });

  it('allows normal startup when disabled without a token and closes the count endpoint', async () => {
    for (const enabled of [undefined, 'false']) {
      expect(isStagingCountEnabled({ STAGING_COUNT_ENABLED: enabled })).toBe(false);
      const disabledEnv = env({ STAGING_COUNT_ENABLED: enabled, STAGING_COUNT_TOKEN: undefined });
      expect(() => assertStagingCountStartupConfig(disabledEnv)).not.toThrow();

      const healthRes = await workerEntry.fetch(
        new Request('https://stg-api.musubo.jp/api/health'),
        disabledEnv as never,
        {} as never,
      );
      expect(healthRes.status).toBe(200);

      const countRes = await workerEntry.fetch(
        new Request(`https://stg-api.musubo.jp${url}`, { headers: { authorization: `Bearer ${validToken}` } }),
        disabledEnv as never,
        {} as never,
      );
      expect(countRes.status).toBe(404);
      expect(disabledEnv.DB.prepare).not.toHaveBeenCalled();
    }
  });

  it('rejects missing, short, or misplaced tokens at the real Worker fetch entry point', async () => {
    const validEnv = env({ STAGING_COUNT_ENABLED: 'true', STAGING_COUNT_TOKEN: validToken });
    expect(() => assertStagingCountStartupConfig(validEnv)).not.toThrow();
    const okCountRes = await workerEntry.fetch(
      new Request(`https://stg-api.musubo.jp${url}`, { headers: { authorization: `Bearer ${validToken}` } }),
      validEnv as never,
      {} as never,
    );
    expect(okCountRes.status).toBe(200);
    const okHealthRes = await workerEntry.fetch(
      new Request('https://stg-api.musubo.jp/api/health'),
      validEnv as never,
      {} as never,
    );
    expect(okHealthRes.status).toBe(200);

    // 有効化時に鍵が未設定・空文字なら実際の Worker 入口で全 HTTP 要求（集計口・通常口とも）を起動拒否する
    for (const missingToken of [undefined, '']) {
      const missingEnv = env({ STAGING_COUNT_ENABLED: 'true', STAGING_COUNT_TOKEN: missingToken });
      expect(() => assertStagingCountStartupConfig(missingEnv)).toThrow('staging_count_token_missing');
      for (const path of [url, '/api/health']) {
        expect(() => workerEntry.fetch(
          new Request(`https://stg-api.musubo.jp${path}`, { headers: { authorization: `Bearer ${validToken}` } }),
          missingEnv as never,
          {} as never,
        )).toThrow('staging_count_token_missing');
      }
      expect(missingEnv.DB.prepare).not.toHaveBeenCalled();
    }

    // 短い鍵・空白入り鍵は有効時・無効時とも実際の Worker 入口で全 HTTP 要求を fail-fast で拒否する
    for (const shortToken of ['short-token', 'a'.repeat(STAGING_COUNT_TOKEN_MIN_LENGTH - 1), ' '.repeat(STAGING_COUNT_TOKEN_MIN_LENGTH), ` ${validToken}`]) {
      for (const enabled of ['true', 'false', undefined]) {
        const shortEnv = env({ STAGING_COUNT_ENABLED: enabled, STAGING_COUNT_TOKEN: shortToken });
        expect(() => assertStagingCountStartupConfig(shortEnv)).toThrow('staging_count_token_too_short');
        for (const path of [url, '/api/health']) {
          expect(() => workerEntry.fetch(
            new Request(`https://stg-api.musubo.jp${path}`, { headers: { authorization: `Bearer ${shortToken}` } }),
            shortEnv as never,
            {} as never,
          )).toThrow('staging_count_token_too_short');
        }
        expect(shortEnv.DB.prepare).not.toHaveBeenCalled();
      }
    }

    // 無効時でも空文字の鍵が残っていれば設定異常として起動拒否する
    expect(() => workerEntry.fetch(
      new Request('https://stg-api.musubo.jp/api/health'),
      env({ STAGING_COUNT_ENABLED: 'false', STAGING_COUNT_TOKEN: '' }) as never,
      {} as never,
    )).toThrow('staging_count_token_too_short');

    // 本番・別 DB に有効化フラグや鍵が置かれた場合は実際の Worker 入口で起動拒否する
    for (const badEnv of [
      env({ DEPLOY_ENV: 'production', STAGING_COUNT_ENABLED: 'true', STAGING_COUNT_TOKEN: undefined }),
      env({ DEPLOY_ENV: 'production', STAGING_COUNT_ENABLED: undefined, STAGING_COUNT_TOKEN: validToken }),
      env({ D1_DATABASE_ID: 'other-db', STAGING_COUNT_ENABLED: 'true', STAGING_COUNT_TOKEN: validToken }),
    ]) {
      expect(() => assertStagingCountStartupConfig(badEnv)).toThrow('staging_count_token_forbidden_in_environment');
      expect(() => workerEntry.fetch(
        new Request('https://stg-api.musubo.jp/api/health'),
        badEnv as never,
        {} as never,
      )).toThrow('staging_count_token_forbidden_in_environment');
      expect(badEnv.DB.prepare).not.toHaveBeenCalled();
    }
  });
});

it('runs all fixed counts against representative SQLite data', async () => {
  const Database = (await import('better-sqlite3')).default;
  const db = new Database(':memory:');
  try {
    db.exec(`
      CREATE TABLE notifications(id TEXT, line_account_id TEXT, channel TEXT, metadata TEXT, event_type TEXT, category TEXT);
      CREATE TABLE broadcasts(id TEXT);
      CREATE TABLE broadcast_execution_contexts(broadcast_id TEXT, created_via TEXT);
      CREATE TABLE mcp_call_logs(target_type TEXT, target_id TEXT, result TEXT);
      CREATE TABLE staff_notification_reads(notification_id TEXT, staff_id TEXT);
      CREATE TABLE line_accounts(id TEXT, tenant_id TEXT);
      CREATE TABLE staff_members(id TEXT, tenant_id TEXT, is_active INTEGER, invite_status TEXT, role TEXT, access_level TEXT, permission_keys TEXT, account_scope TEXT);
      CREATE TABLE tenants(id TEXT, status TEXT);
      CREATE TABLE staff_account_scopes(staff_id TEXT, line_account_id TEXT);
      CREATE TABLE nen_photo_submissions(id TEXT, line_account_id TEXT);
      CREATE TABLE media_file_scans(subject_kind TEXT, subject_id TEXT, line_account_id TEXT, status TEXT);
      INSERT INTO notifications VALUES ('n1','a1','dashboard',NULL,'broadcast.approval.requested','update'),('n2','a1','email',NULL,'unrelated','other');
      INSERT INTO staff_notification_reads VALUES ('n1','s1');
      INSERT INTO line_accounts VALUES ('a1',NULL);
      INSERT INTO staff_members VALUES ('s1',NULL,1,'active','owner','full','[]','all');
      INSERT INTO nen_photo_submissions VALUES ('p1','a1'),('p2','a1');
      INSERT INTO media_file_scans VALUES ('photo','p1','a1','clean');
    `);
    const result = Object.fromEntries(Object.entries(COUNT_SQL).map(([name, sql]) => [name, (db.prepare(sql).get() as {count: number}).count]));
    for (const name of ['approval_notifications', 'approval_center_visible', 'approval_affected_accounts', 'approval_read_records', 'approval_quarantined_notifications', 'approval_quarantined_center_visible', 'approval_quarantined_visible_staff', 'approval_quarantined_staff_with_reads', 'photo_safety_recheck', 'approval_scope_quarantined_unknown_approval', 'approval_reason_missing_or_invalid_broadcast_id', 'approval_quarantined_staff_approve_0']) expect(result[name], name).toBe(1);
    expect(result.approval_scope_mcp_broadcast_approvers).toBe(0);
    expect(result.approval_reason_context_manual).toBe(0);
    expect(result.approval_quarantined_staff_approve_1).toBe(0);
  } finally { db.close(); }
});

it('logs failures without request secrets, SQL or database errors', async () => {
  const e = env(), spy = vi.spyOn(console, 'info').mockImplementation(() => {});
  try {
    await request(url, e, { headers: { authorization: `Bearer ${'w'.repeat(32)}` } });
    e.first.mockRejectedValue(new Error('private-db-error'));
    const response = await request(url, e, { headers: { authorization: `Bearer ${validToken}` } });
    expect(response.status).toBe(503);
    expect(spy.mock.calls.map(call => JSON.parse(String(call[0])))).toEqual([
      expect.objectContaining({ timestamp: expect.any(String), code: 'staging_count.approval_notifications', status: 401 }),
      expect.objectContaining({ timestamp: expect.any(String), code: 'staging_count.approval_notifications', status: 503 }),
    ]);
    expect(spy.mock.calls.map(call => JSON.parse(String(call[0])))).toSatisfy((entries: Array<Record<string, unknown>>) => entries.every(entry => !('count' in entry)));
    expect(JSON.stringify(spy.mock.calls)).not.toMatch(new RegExp(`private|${validToken}|SELECT`));
  } finally { spy.mockRestore(); }
});

it('uses prepare and first only, without D1 write methods', async () => {
  const e = env();
  const exec = vi.fn(), batch = vi.fn();
  Object.assign(e.DB, { exec, batch });
  const r = await request(url, e, { headers: { authorization: `Bearer ${validToken}` } });
  expect(r.status).toBe(200);
  expect(e.DB.prepare).toHaveBeenCalledOnce();
  expect(e.first).toHaveBeenCalledOnce();
  expect(exec).not.toHaveBeenCalled();
  expect(batch).not.toHaveBeenCalled();
});

it('returns the query completion time', async () => {
  vi.useFakeTimers();
  const e = env();
  try {
    vi.setSystemTime(new Date('2026-12-02T00:00:00Z'));
    e.first.mockImplementation(async () => {
      vi.setSystemTime(new Date('2026-12-02T00:01:00Z'));
      return { count: 1 };
    });
    const response = await request(url, e, { headers: { authorization: `Bearer ${validToken}` } });
    expect((await response.json() as { countedAt: string }).countedAt).toBe('2026-12-02T00:01:00.000Z');
  } finally { vi.useRealTimers(); }
});

it('logs the fixed name for every allowed query without sending text to D1', async () => {
  const e = env(), spy = vi.spyOn(console, 'info').mockImplementation(() => {});
  try {
    for (const name of Object.keys(COUNT_SQL)) {
      const response = await request(`/internal/staging-counts/${name}`, e, { headers: { authorization: `Bearer ${validToken}` } });
      expect(response.status).toBe(200);
      const log = JSON.parse(String(spy.mock.calls.at(-1)?.[0]));
      expect(log.code).toBe(`staging_count.${name}`);
      expect(log.count).toBe(3);
      expect(log.status).toBe(200);
    }
    expect(JSON.stringify(spy.mock.calls)).not.toContain(validToken);
  } finally { spy.mockRestore(); }
});
