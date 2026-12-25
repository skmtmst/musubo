import Database from 'better-sqlite3';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { APPROVAL_NOTICE_WAITING_CODE, holdApprovalNotice, readApprovalNoticeRecord } from '../src/affiliate-offers.js';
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
