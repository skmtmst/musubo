import Database from 'better-sqlite3';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { APPROVAL_NOTICE_WAITING_CODE, dropHeldApprovalNotices, holdApprovalNotice, readApprovalNoticeRecord } from '../src/affiliate-offers.js';
import { OUTBOUND_HOLD_CODES } from '../src/outbound-holds.js';
import { countApprovalNotices, listApprovalNotices, rewardOutOfSync } from '../src/affiliate-unsynced-rewards.js';
import { asD1 } from './d1-test-helper.js';

/* 済んでいない承認の知らせの数え方と、知らせだけを送ってよいかの元になる記録を、本物の表で確かめる。 */
const TENANT = '00000000-0000-4000-8000-000000000001';
const NOW = '2026-10-01T00:00:00.000Z';
const AT = '2026-09-01T00:00:00.000Z';
const scope = { tenantId: TENANT, lineAccountId: 'account-1' };
let sqlite: Database.Database;
let db: D1Database;

/** 成果1件と、その承認の知らせの記録1件。 */
const seed = (id: string, status: string, opts: { affiliate?: string; version?: string; lease?: string | null } = {}) => {
  sqlite.prepare(`INSERT INTO conversion_events (id, conversion_point_id, friend_id, affiliate_id, attributed_ref_code, approval_status, approved_at, created_at)
    VALUES (?, 'point-1', 'friend-1', ?, 'r', 'approved', ?, ?)`).run(id, opts.affiliate ?? 'affiliate-1', AT, AT);
  const failed = status === 'failed' || status === 'unknown';
  sqlite.prepare(`INSERT INTO outbound_send_requests (idempotency_key, channel, resource_id, payload_hash, line_account_id, status, response_id, failure_code,
      attempt_count, retryable, last_failed_at, lease_token, lease_expires_at, created_at, updated_at, completed_at)
    VALUES (?, 'line', ?, 'h', 'account-1', ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?)`).run(
    `k-${id}`, `affiliate-approval:${id}:${opts.version ?? AT}`, status, status === 'succeeded' ? 'r' : null, failed ? 'X' : null,
    status === 'failed' ? 1 : 0, failed ? AT : null, status === 'in_progress' ? 't' : null, status === 'in_progress' ? (opts.lease ?? null) : null,
    AT, AT, status === 'succeeded' ? AT : null,
  );
};

beforeEach(() => {
  sqlite = new Database(':memory:');
  sqlite.exec(readFileSync(join(import.meta.dirname, '..', 'bootstrap.sql'), 'utf8'));
  sqlite.exec(`
    INSERT OR IGNORE INTO tenants (id, name) VALUES ('other-tenant', '別の組織');
    INSERT INTO line_accounts (id, channel_id, name, channel_access_token, channel_secret, tenant_id) VALUES ('account-1', 'channel-1', '本店', 'token', 'secret', '${TENANT}'), ('account-2', 'channel-2', '別店', 'token2', 'secret2', 'other-tenant');
    INSERT INTO friends (id, line_user_id, display_name, line_account_id) VALUES ('friend-1', 'U1', '見本の友だち', 'account-1'), ('friend-2', 'U2', '見本の二人目', 'account-1'), ('friend-3', 'U3', '見本の三人目', 'account-1');
    INSERT INTO affiliates (id, name, code, friend_id, tenant_id, line_account_id, notify_on_conversion) VALUES
      ('affiliate-1', '見本の紹介者', 'a1', 'friend-1', '${TENANT}', 'account-1', 1),
      ('affiliate-off', '知らせを切った紹介者', 'a2', 'friend-2', '${TENANT}', 'account-1', 0),
      ('affiliate-other', '別の組織の紹介者', 'a3', 'friend-3', 'other-tenant', 'account-1', 1);
    INSERT INTO conversion_points (id, name, event_type, value, line_account_id) VALUES ('point-1', '購入', 'purchase', 10000, 'account-1');
  `);
  db = asD1(sqlite);
});

describe('済んでいない承認の知らせの数', () => {
  it('断られた物と届いたか分からない物を分けて数え、済んだ・送っている最中・数えない物は入れない', async () => {
    seed('refused', 'failed');
    seed('unknown', 'unknown');
    seed('expired', 'in_progress', { lease: '2026-09-02T00:00:00.000Z' });
    seed('sending', 'in_progress', { lease: '2026-12-01T00:00:00.000Z' });
    seed('sent', 'succeeded');
    seed('off', 'failed', { affiliate: 'affiliate-off' });
    seed('off-unknown', 'unknown', { affiliate: 'affiliate-off' });
    seed('other', 'failed', { affiliate: 'affiliate-other' });
    seed('old', 'failed', { version: '2026-08-01T00:00:00.000Z' });
    expect(await countApprovalNotices(db, scope, NOW)).toEqual({ refused: 1, unknown: 3 });
    const listed = await listApprovalNotices(db, scope, 1, NOW);
    expect(listed.count).toBe(4);
    expect(listed.items.map((item) => [item.eventId, item.kind])).toEqual(expect.arrayContaining([['refused', 'refused'], ['unknown', 'unknown'], ['expired', 'unknown'], ['off-unknown', 'unknown']]));
  });

  it('知らせが無ければ、どちらも 0', async () => {
    expect(await countApprovalNotices(db, scope, NOW)).toEqual({ refused: 0, unknown: 0 });
  });
});

describe('知らせだけを送ってよいかの元になる記録', () => {
  it('今の版の送信の印か送信の記録があれば、知らせの段まで進んだと読む。前の版の記録は数えない', async () => {
    seed('ev', 'failed', { version: '2026-08-01T00:00:00.000Z' });
    expect(await readApprovalNoticeRecord(db, 'ev', AT)).toMatchObject({ marked: false, status: null, waiting: false });
    sqlite.exec(`UPDATE conversion_events SET approval_notified_generation = '${AT}' WHERE id = 'ev'`);
    expect(await readApprovalNoticeRecord(db, 'ev', AT)).toMatchObject({ marked: true, status: null, waiting: false });
    seed('ev2', 'failed');
    expect(await readApprovalNoticeRecord(db, 'ev2', AT)).toMatchObject({ marked: false, status: 'failed', waiting: false });
  });

  it('後の処理を待っている知らせは、知らせの段に進んだとは読まず、済んでいない知らせの数にも一覧にも入れない', async () => {
    seed('ev', 'failed');
    sqlite.exec(`UPDATE outbound_send_requests SET failure_code = '${APPROVAL_NOTICE_WAITING_CODE}', retryable = 0 WHERE idempotency_key = 'k-ev'`);
    expect(await readApprovalNoticeRecord(db, 'ev', AT)).toMatchObject({ marked: false, status: 'failed', waiting: true });
    expect(await countApprovalNotices(db, scope, NOW)).toEqual({ refused: 0, unknown: 0 });
    expect((await listApprovalNotices(db, scope, 1, NOW)).count).toBe(0);
  });

  it('待っている記録は、今の版で承認済み・まだ送り始めていない・知らせを受け取る紹介者の時だけ残し、ある記録は書き換えない', async () => {
    const event = (id: string, affiliate = 'affiliate-1') => sqlite.prepare(`INSERT INTO conversion_events (id, conversion_point_id, friend_id, affiliate_id, attributed_ref_code, approval_status, approved_at, created_at)
      VALUES (?, 'point-1', 'friend-1', ?, 'r', 'approved', ?, ?)`).run(id, affiliate, AT, AT);
    const hold = (id: string, at = AT) => holdApprovalNotice(db, id, at, { key: `k-${id}`, now: NOW });
    const rows = () => sqlite.prepare(`SELECT idempotency_key AS k, status, failure_code AS code, line_account_id AS account FROM outbound_send_requests ORDER BY k`).all();
    event('ev');
    expect(await hold('ev')).toBe(true);
    expect(await hold('ev')).toBe(true);
    event('old-version');
    expect(await hold('old-version', '2026-08-01T00:00:00.000Z')).toBe(false);
    event('marked');
    sqlite.exec(`UPDATE conversion_events SET approval_notified_generation = '${AT}' WHERE id = 'marked'`);
    expect(await hold('marked')).toBe(false);
    event('off', 'affiliate-off');
    expect(await hold('off')).toBe(false);
    event('rejected');
    sqlite.exec(`UPDATE conversion_events SET approval_status = 'rejected' WHERE id = 'rejected'`);
    expect(await hold('rejected')).toBe(false);
    seed('sent', 'succeeded');
    expect(await holdApprovalNotice(db, 'sent', AT, { key: 'k-sent', now: NOW })).toBe(false);
    expect(rows()).toEqual([
      { k: 'k-ev', status: 'failed', code: APPROVAL_NOTICE_WAITING_CODE, account: 'account-1' },
      { k: 'k-sent', status: 'succeeded', code: null, account: 'account-1' },
    ]);
  });

  it('承認した成果の報酬の記録が取り消されたままなら、食い違いとして読む。どの店の記録でも見る', async () => {
    seed('ev', 'failed');
    expect(await rewardOutOfSync(db, 'ev')).toBe(false);
    sqlite.exec(`INSERT INTO affiliate_reward_entries (id, organization_id, line_account_id, affiliate_id, conversion_event_id, entry_type, amount_minor, status, idempotency_key)
      VALUES ('c', 'other-tenant', 'account-2', 'affiliate-1', 'ev', 'credit', 300, 'reversed', 'c'), ('d', 'other-tenant', 'account-2', 'affiliate-1', 'ev', 'debit', 300, 'reversed', 'd')`);
    expect(await rewardOutOfSync(db, 'ev')).toBe(true);
    sqlite.exec(`UPDATE affiliate_reward_entries SET status = 'settled' WHERE id = 'c'`);
    expect(await rewardOutOfSync(db, 'ev')).toBe(false);
  });
});

describe('待ちの印の一覧', () => {
  /** 待ち・保留の印として名付けた定数。どれも、送信の失敗の数え方から外す一覧に入っていないといけない。 */
  const holdConstants = () => ['packages/db/src', 'apps/worker/src'].flatMap((dir) => {
    const root = join(import.meta.dirname, '..', '..', '..', dir);
    return readdirSync(root, { recursive: true, encoding: 'utf8' })
      .filter((file) => file.endsWith('.ts') && !file.endsWith('.test.ts'))
      .flatMap((file) => [...readFileSync(join(root, file), 'utf8').matchAll(/export const \w+_(?:WAITING|PENDING|HOLD)_CODE\s*=\s*'([A-Z_]+)'/g)]
        .map((match) => match[1]!));
  });

  it('待ち・保留の印は全部、送信の失敗として並べない一覧に入っている', () => {
    const found = holdConstants();
    expect(found).toEqual(expect.arrayContaining([APPROVAL_NOTICE_WAITING_CODE, 'STATEMENT_NOTICE_PENDING']));
    expect(found.filter((code) => !OUTBOUND_HOLD_CODES.includes(code))).toEqual([]);
  });
});

describe('待ちの行の置き場所と消し方', () => {
  const event = (id: string, at = AT) => sqlite.prepare(`INSERT INTO conversion_events (id, conversion_point_id, friend_id, affiliate_id, attributed_ref_code, approval_status, approved_at, created_at)
    VALUES (?, 'point-1', 'friend-1', 'affiliate-1', 'r', 'approved', ?, ?)`).run(id, at, at);
  const keys = () => sqlite.prepare(`SELECT idempotency_key AS k FROM outbound_send_requests ORDER BY k`).all().map((row) => (row as { k: string }).k);
  const waiting = (key: string, id: string, at: string) => sqlite.prepare(`INSERT INTO outbound_send_requests (idempotency_key, channel, resource_id, payload_hash, line_account_id, status, failure_code,
      attempt_count, retryable, last_failed_at, created_at, updated_at) VALUES (?, 'line', ?, 'h', 'account-1', 'failed', ?, 1, 0, ?, ?, ?)`)
    .run(key, `affiliate-approval:${id}:${at}`, APPROVAL_NOTICE_WAITING_CODE, AT, AT, AT);

  it('待ちの行は成果の地点の店に置き、紹介者の店を変えても同じ店のまま', async () => {
    event('ev');
    sqlite.exec(`UPDATE affiliates SET line_account_id = 'account-2' WHERE id = 'affiliate-1'`);
    expect(await holdApprovalNotice(db, 'ev', AT, { key: 'k-ev', now: NOW })).toBe(true);
    expect(sqlite.prepare(`SELECT line_account_id AS account FROM outbound_send_requests`).all()).toEqual([{ account: 'account-1' }]);
  });

  it('判断を変えた時は今の版の待ちの行だけを残し、成果を消す時は全部の版を消す。送った・断られた記録と、ほかの成果の待ちの行は残す', async () => {
    const OLD = '2026-08-01T00:00:00.000Z';
    event('ev');
    event('other');
    waiting('wait-now', 'ev', AT);
    waiting('wait-old', 'ev', OLD);
    waiting('wait-other', 'other', OLD);
    seed('sent', 'succeeded');
    sqlite.exec(`UPDATE outbound_send_requests SET resource_id = 'affiliate-approval:ev:${OLD}x' WHERE idempotency_key = 'k-sent'`);
    seed('refused', 'failed');
    sqlite.exec(`UPDATE outbound_send_requests SET resource_id = 'affiliate-approval:ev:${OLD}y' WHERE idempotency_key = 'k-refused'`);
    await dropHeldApprovalNotices(db, 'ce.id = ?', ['ev'], 'current').run();
    expect(keys()).toEqual(['k-refused', 'k-sent', 'wait-now', 'wait-other']);
    sqlite.exec(`UPDATE conversion_events SET approval_status = 'rejected' WHERE id = 'ev'`);
    await dropHeldApprovalNotices(db, 'ce.id = ?', ['ev'], 'current').run();
    expect(keys()).toEqual(['k-refused', 'k-sent', 'wait-other']);
    waiting('wait-now', 'ev', AT);
    sqlite.exec(`UPDATE conversion_events SET approval_status = 'approved' WHERE id = 'ev'`);
    await dropHeldApprovalNotices(db, 'ce.id = ?', ['ev'], 'none').run();
    expect(keys()).toEqual(['k-refused', 'k-sent', 'wait-other']);
  });

  it('成果の番号が別の成果の番号の頭と同じでも、その成果の待ちの行だけを消す', async () => {
    event('ev');
    event('ev-2');
    waiting('wait-ev', 'ev', AT);
    waiting('wait-ev-2', 'ev-2', AT);
    await dropHeldApprovalNotices(db, 'ce.id = ?', ['ev'], 'none').run();
    expect(keys()).toEqual(['wait-ev-2']);
  });

  it('店の無い地点の成果でも、その成果の待ちの行を消す。ほかの成果の店の無い行と、ほかの店の行は残す', async () => {
    sqlite.exec(`INSERT INTO conversion_points (id, name, event_type, value, line_account_id) VALUES ('point-none', '店の無い地点', 'purchase', 100, NULL)`);
    const none = (id: string) => sqlite.prepare(`INSERT INTO conversion_events (id, conversion_point_id, friend_id, affiliate_id, attributed_ref_code, approval_status, approved_at, created_at)
      VALUES (?, 'point-none', 'friend-1', 'affiliate-1', 'r', 'approved', ?, ?)`).run(id, AT, AT);
    none('ev-none');
    none('ev-none-2');
    event('ev');
    waiting('wait-none', 'ev-none', AT);
    waiting('wait-none-2', 'ev-none-2', AT);
    waiting('wait-ev', 'ev', AT);
    sqlite.exec(`UPDATE outbound_send_requests SET line_account_id = NULL WHERE idempotency_key IN ('wait-none', 'wait-none-2')`);
    sqlite.exec(`UPDATE conversion_events SET approval_status = 'rejected' WHERE id = 'ev-none'`);
    await dropHeldApprovalNotices(db, 'ce.id = ?', ['ev-none'], 'current').run();
    expect(keys()).toEqual(['wait-ev', 'wait-none-2']);
    await dropHeldApprovalNotices(db, 'ce.id = ?', ['ev-none-2'], 'none').run();
    expect(keys()).toEqual(['wait-ev']);
  });
});
