import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import {
  activateLineAccount,
  archiveLineAccount,
  deactivateLineAccount,
  getLineAccountArchiveBlockers,
  LineAccountLifecycleError,
  listAutoSwitchedOutPoolAccounts,
  listSkippedDeliveries,
  recordPoolSwitchEvent,
  recordSkippedDelivery,
  restoreLineAccount,
  setDefaultLineAccount,
  subscribeLineAccountStop,
  updateLineAccountFields,
} from '../src/line-accounts.js';
import { asD1 } from './d1-test-helper.js';

function setup() {
  const sqlite = new Database(':memory:');
  sqlite.exec(readFileSync(join(import.meta.dirname, '..', 'bootstrap.sql'), 'utf8'));
  sqlite.prepare(`INSERT INTO tenants (id, name) VALUES (?, ?)`).run('tenant-a', 'A社');
  const insert = sqlite.prepare(`
    INSERT INTO line_accounts
      (id, channel_id, name, channel_access_token, channel_secret,
       is_active, is_default, tenant_id)
    VALUES (?, ?, ?, 'token', 'secret', ?, ?, 'tenant-a')
  `);
  insert.run('account-a', 'channel-a', 'A', 1, 1);
  insert.run('account-b', 'channel-b', 'B', 1, 0);
  return { sqlite, db: asD1(sqlite) };
}

describe('LINE account default and archive lifecycle', () => {
  it('saves timezone without changing credentials and rejects invalid zones', async () => {
    const { sqlite, db } = setup();
    await updateLineAccountFields(db, 'account-b', { timezone: 'Europe/Paris' });
    expect(sqlite.prepare("SELECT timezone, channel_access_token FROM line_accounts WHERE id = 'account-b'").get()).toEqual({ timezone: 'Europe/Paris', channel_access_token: 'token' });
    await expect(updateLineAccountFields(db, 'account-b', { timezone: 'invalid/zone' })).rejects.toThrow();
  });
  it('stores and clears an official profile short URL', async () => {
    const { sqlite, db } = setup();

    const stored = await updateLineAccountFields(db, 'account-b', {
      officialProfileUrl: 'https://lin.ee/nen-official',
    });
    expect(stored?.official_profile_url).toBe('https://lin.ee/nen-official');
    expect(sqlite.prepare(
      `SELECT official_profile_url FROM line_accounts WHERE id = 'account-b'`,
    ).get()).toEqual({ official_profile_url: 'https://lin.ee/nen-official' });

    const cleared = await updateLineAccountFields(db, 'account-b', { officialProfileUrl: null });
    expect(cleared?.official_profile_url).toBeNull();
  });

  it('keeps exactly one active default in an organization', async () => {
    const { sqlite, db } = setup();

    const changed = await setDefaultLineAccount(db, 'account-b', 'tenant-a');

    expect(changed?.is_default).toBe(1);
    expect(sqlite.prepare(
      `SELECT id FROM line_accounts WHERE tenant_id = 'tenant-a' AND is_default = 1`,
    ).all()).toEqual([{ id: 'account-b' }]);
    expect(() => sqlite.prepare(
      `UPDATE line_accounts SET is_default = 1 WHERE id = 'account-a'`,
    ).run()).toThrow(/UNIQUE constraint failed/);
    await expect(updateLineAccountFields(db, 'account-b', { isActive: false }))
      .rejects.toMatchObject<Partial<LineAccountLifecycleError>>({ code: 'ACCOUNT_DEFAULT' });
  });

  it('checks delivery and pool blockers, archives without deleting, then restores stopped', async () => {
    const { sqlite, db } = setup();
    sqlite.prepare(`UPDATE line_accounts SET is_active = 0 WHERE id = 'account-b'`).run();
    sqlite.prepare(`
      INSERT INTO broadcasts
        (id, title, message_type, message_content, status, line_account_id)
      VALUES ('broadcast-b', '予約配信', 'text', '本文', 'scheduled', 'account-b')
    `).run();
    sqlite.prepare(`
      INSERT INTO traffic_pools
        (id, slug, name, active_account_id, created_at, updated_at)
      VALUES ('pool-b', 'pool-b', 'B用', 'account-b', '2026-09-04', '2026-09-04')
    `).run();

    await expect(getLineAccountArchiveBlockers(db, 'account-b')).resolves.toEqual([
      'delivery_job_running',
      'traffic_pool_member',
    ]);
    await expect(archiveLineAccount(db, 'account-b', 'owner-a', '利用終了'))
      .rejects.toMatchObject<Partial<LineAccountLifecycleError>>({
        code: 'ACCOUNT_HAS_ACTIVE_DELIVERY',
      });

    sqlite.prepare(`DELETE FROM broadcasts WHERE id = 'broadcast-b'`).run();
    sqlite.prepare(`DELETE FROM traffic_pools WHERE id = 'pool-b'`).run();
    const archived = await archiveLineAccount(db, 'account-b', 'owner-a', '利用終了');
    expect(archived).toMatchObject({
      id: 'account-b',
      is_active: 0,
      is_default: 0,
      archived_by: 'owner-a',
      archived_reason: '利用終了',
    });
    expect(archived?.archived_at).toBeTruthy();
    expect(sqlite.prepare(`SELECT COUNT(*) AS count FROM line_accounts WHERE id = 'account-b'`).get())
      .toEqual({ count: 1 });
    await expect(updateLineAccountFields(db, 'account-b', { role: 'retired' }))
      .rejects.toMatchObject<Partial<LineAccountLifecycleError>>({ code: 'ACCOUNT_ARCHIVED' });

    const restored = await restoreLineAccount(db, 'account-b');
    expect(restored).toMatchObject({
      id: 'account-b',
      is_active: 0,
      is_default: 0,
      archived_at: null,
      archived_by: null,
      archived_reason: null,
    });
  });
});

// 送受信の停止・再開。止めた理由と時刻を残し、再開で消す。
describe('送受信の停止と再開', () => {
  it('理由つきで止めて、再開すると理由を消す', async () => {
    const { db } = setup();

    const stopped = await deactivateLineAccount(db, 'account-b', {
      reason: 'manual',
      detail: 'LINE側の不具合調査のため',
    });
    expect(stopped).toMatchObject({
      is_active: 0,
      inactive_reason: 'manual',
      inactive_reason_detail: 'LINE側の不具合調査のため',
    });
    expect(stopped?.inactivated_at).toBeTruthy();

    const resumed = await activateLineAccount(db, 'account-b');
    expect(resumed).toMatchObject({
      is_active: 1,
      inactive_reason: null,
      inactive_reason_detail: null,
      inactivated_at: null,
    });
  });

  it('既定アカウントは止められない（ACCOUNT_DEFAULT）', async () => {
    const { db } = setup();
    await expect(
      deactivateLineAccount(db, 'account-a', { reason: 'manual', detail: 'x' }),
    ).rejects.toMatchObject<Partial<LineAccountLifecycleError>>({ code: 'ACCOUNT_DEFAULT' });
  });

  it('アーカイブ済みは止められない（ACCOUNT_ARCHIVED）', async () => {
    const { sqlite, db } = setup();
    sqlite.prepare(`UPDATE line_accounts SET is_active = 0, archived_at = '2026-09-01' WHERE id = 'account-b'`).run();
    await expect(
      deactivateLineAccount(db, 'account-b', { reason: 'manual', detail: 'x' }),
    ).rejects.toMatchObject<Partial<LineAccountLifecycleError>>({ code: 'ACCOUNT_ARCHIVED' });
  });
});

// 止めている間に送らなかった配信の台帳。
describe('送れなかった配信の記録', () => {
  it('同じ配信は一度だけ残す', async () => {
    const { sqlite, db } = setup();
    const input = { lineAccountId: 'account-b', kind: 'broadcast', refId: 'bc-1', title: '朝の配信' };
    await recordSkippedDelivery(db, input);
    await recordSkippedDelivery(db, input);

    const rows = await listSkippedDeliveries(db, 'account-b');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ kind: 'broadcast', ref_id: 'bc-1', reason: 'account_inactive' });
    expect(sqlite.prepare(`SELECT COUNT(*) AS c FROM account_skipped_deliveries`).get())
      .toEqual({ c: 1 });
  });
});

// プールの自動入れ替えの記録。
describe('プール切替の記録', () => {
  it('out→in の直近状態だけを「外れ中」として返す', async () => {
    const { sqlite, db } = setup();
    sqlite.prepare(`
      INSERT INTO traffic_pools (id, slug, name, active_account_id, created_at, updated_at)
      VALUES ('pool-b', 'pool-b', 'B用', 'account-b', '2026-09-04', '2026-09-04')
    `).run();

    // out だけの account-b は「外れ中」
    await recordPoolSwitchEvent(db, { poolId: 'pool-b', lineAccountId: 'account-b', direction: 'out', reason: 'unhealthy' });
    expect(await listAutoSwitchedOutPoolAccounts(db)).toEqual([
      { pool_id: 'pool-b', line_account_id: 'account-b', switched_at: expect.any(String) },
    ]);

    // in を記録したあとは「外れ中」に出ない
    await recordPoolSwitchEvent(db, { poolId: 'pool-b', lineAccountId: 'account-b', direction: 'in', reason: 'recovered' });
    expect(await listAutoSwitchedOutPoolAccounts(db)).toEqual([]);

    // 再度 out ならまた「外れ中」に出る
    await recordPoolSwitchEvent(db, { poolId: 'pool-b', lineAccountId: 'account-b', direction: 'out', reason: 'unhealthy' });
    expect(await listAutoSwitchedOutPoolAccounts(db)).toHaveLength(1);
  });
});

describe('LINEアカウント削除時のInstagram個人情報と再送防止記録の扱い', () => {
  it('未解決のInstagram返信があっても削除を止めず、個人情報と再送防止記録を消して件数のみの監査記録を残す', async () => {
    const { sqlite, db } = setup();
    sqlite.prepare(`UPDATE line_accounts SET is_active = 0 WHERE id = 'account-b'`).run();
    const now = '2026-12-04T00:00:00.000Z';
    const future = '2027-01-01T00:00:00.000Z';

    for (const accountId of ['account-a', 'account-b']) {
      sqlite.prepare(`
        INSERT INTO instagram_connections
          (id, line_account_id, page_id, instagram_id, page_name, username, page_token_encrypted, user_token_encrypted, expires_at, refreshed_at, connected_by, version, scopes, sort_order)
        VALUES (?, ?, ?, ?, '秘密の店舗名', 'secret_user', 'enc-page-token', 'enc-user-token', ?, ?, 'staff-1', 1, 'instagram_business_basic', 0)
      `).run(`igc-${accountId}`, accountId, `page-${accountId}`, `ig-${accountId}`, future, now);
      sqlite.prepare(`
        INSERT INTO instagram_messages
          (id, line_account_id, instagram_id, sender_id, recipient_id, content, received_at, created_at)
        VALUES (?, ?, ?, ?, ?, '山田太郎の住所と電話番号', ?, ?)
      `).run(`msg-${accountId}`, accountId, `ig-${accountId}`, `sender-${accountId}`, `ig-${accountId}`, now, now);
      sqlite.prepare(`
        INSERT INTO instagram_outbound_messages
          (idempotency_key, line_account_id, instagram_id, sender_id, staff_id, content, status, created_at, resolved_by_staff_id, resolved_at, resolution_kind, resolution_evidence)
        VALUES (?, ?, ?, ?, 'staff-secret', '顧客宛の秘密本文', 'unknown', ?, NULL, NULL, NULL, '自由記述の確認メモ')
      `).run(`key-unknown-${accountId}`, accountId, `ig-${accountId}`, `sender-${accountId}`, now);
      sqlite.prepare(`
        INSERT INTO instagram_outbound_messages
          (idempotency_key, line_account_id, instagram_id, sender_id, staff_id, content, status, created_at, resolved_by_staff_id, resolved_at, resolution_kind, resolution_evidence)
        VALUES (?, ?, ?, ?, 'staff-secret', '別の秘密本文', 'not_sent_confirmed', ?, 'staff-resolver', ?, 'reason', '担当者名付きの自由記述理由')
      `).run(`key-notsent-${accountId}`, accountId, `ig-${accountId}`, `sender-2-${accountId}`, now, now);
      sqlite.prepare(`
        INSERT INTO instagram_inbox_reads (staff_id, line_account_id, sender_id, last_read_at)
        VALUES ('staff-1', ?, ?, ?)
      `).run(accountId, JSON.stringify([`ig-${accountId}`, `sender-${accountId}`]), now);
      sqlite.prepare(`
        INSERT INTO instagram_oauth_states (state_hash, line_account_id, staff_id, phase, expires_at, created_at)
        VALUES (?, ?, 'staff-1', 'started', ?, ?)
      `).run(`state-${accountId}`, accountId, future, now);
      sqlite.prepare(`
        INSERT INTO account_settings (line_account_id, key, value)
        VALUES (?, ?, 'subscribed')
      `).run(accountId, `instagram.echo_subscription:igc-${accountId}`);
    }

    await expect(getLineAccountArchiveBlockers(db, 'account-b')).resolves.toEqual([]);
    const archived = await archiveLineAccount(db, 'account-b', 'owner-a', 'アカウント削除');
    expect(archived?.archived_at).toBeTruthy();

    for (const table of [
      'instagram_connections',
      'instagram_messages',
      'instagram_outbound_messages',
      'instagram_inbox_reads',
      'instagram_oauth_states',
    ]) {
      expect(sqlite.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE line_account_id = 'account-b'`).get(), table).toEqual({ n: 0 });
      expect((sqlite.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE line_account_id = 'account-a'`).get() as { n: number }).n, table).toBeGreaterThan(0);
    }
    expect(
      sqlite.prepare(`SELECT COUNT(*) AS n FROM account_settings WHERE line_account_id = 'account-b' AND key LIKE 'instagram.echo_subscription:%'`).get(),
    ).toEqual({ n: 0 });

    const audit = sqlite.prepare(
      `SELECT tenant_id, action, line_account_id, actor_principal_id, target_kind, target_id, result, after_json, reason, request_trace_id, retention_class
         FROM audit_events
        WHERE action = 'line_account.instagram_data_purged'`,
    ).get() as Record<string, string | null> | undefined;
    expect(audit).toMatchObject({
      action: 'line_account.instagram_data_purged',
      line_account_id: null,
      actor_principal_id: 'system:retention',
      target_kind: 'instagram_account_data',
      target_id: null,
      result: 'success',
      reason: null,
      request_trace_id: null,
      retention_class: 'security',
    });
    expect(JSON.parse(audit?.after_json ?? '{}')).toEqual({
      deletedConnections: 1,
      deletedInboundCount: 1,
      deletedOutboundTotal: 2,
      deletedUnresolvedOutbound: 2,
      deletedInboxReads: 1,
      deletedOauthStates: 1,
    });
    const serializedAudit = JSON.stringify(audit);
    expect(serializedAudit).not.toMatch(/account-b|owner-a|tenant-a|山田太郎|秘密|sender-account-b|staff-secret|staff-resolver|自由記述|enc-user-token|key-unknown/);
  });

  it('削除直前に別操作で再有効化された競合時は稼働中アカウントのInstagramデータを消さない', async () => {
    const { sqlite, db } = setup();
    sqlite.prepare(`UPDATE line_accounts SET is_active = 0 WHERE id = 'account-b'`).run();
    const now = '2026-12-04T00:00:00.000Z';
    sqlite.prepare(`
      INSERT INTO instagram_outbound_messages
        (idempotency_key, line_account_id, instagram_id, sender_id, staff_id, content, status, created_at)
      VALUES ('key-active-race', 'account-b', 'ig-b', 'sender-b', 'staff-1', '本文', 'pending', ?)
    `).run(now);

    const originalBatch = db.batch.bind(db);
    const racingDb = {
      ...db,
      prepare: db.prepare.bind(db),
      batch: async (stmts: Parameters<typeof db.batch>[0]) => {
        // 事前確認を通過した直後・原子的バッチ直前に別操作がアカウントを再有効化した競合を再現
        sqlite.prepare(`UPDATE line_accounts SET is_active = 1 WHERE id = 'account-b'`).run();
        return originalBatch(stmts);
      },
    } as D1Database;

    let notified = 0;
    const unsubscribe = subscribeLineAccountStop('account-b', () => {
      notified += 1;
    });
    try {
      await expect(archiveLineAccount(racingDb, 'account-b', 'owner-a', 'アカウント削除'))
        .rejects.toMatchObject<Partial<LineAccountLifecycleError>>({ code: 'ACCOUNT_ACTIVE' });
      expect(notified).toBe(0);
    } finally {
      unsubscribe();
    }
    expect(sqlite.prepare(`SELECT COUNT(*) AS n FROM instagram_outbound_messages WHERE line_account_id = 'account-b'`).get())
      .toEqual({ n: 1 });
    expect(sqlite.prepare(`SELECT COUNT(*) AS n FROM audit_events WHERE action = 'line_account.instagram_data_purged'`).get())
      .toEqual({ n: 0 });
  });

  it('停止と削除が確定したときだけ同一プロセス内の中断購読へ通知する', async () => {
    const { db } = setup();
    let hits = 0;
    const unsubscribe = subscribeLineAccountStop('account-b', () => {
      hits += 1;
    });
    try {
      await deactivateLineAccount(db, 'account-b', { reason: 'manual', detail: '停止' });
      expect(hits).toBe(1);
      await archiveLineAccount(db, 'account-b', 'owner-a', '削除');
      expect(hits).toBe(2);
    } finally {
      unsubscribe();
    }
  });
});
