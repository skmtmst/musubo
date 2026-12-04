import { afterEach, beforeEach, expect, it } from 'vitest';
import { createTestD1, type SqliteD1 } from '../test-utils/d1-sqlite.js';
import { purgeInstagramTransientData } from './instagram.js';

let db: SqliteD1;

beforeEach(() => {
  db = createTestD1();
  db.raw.exec(
    "INSERT INTO tenants(id,name) VALUES('t1','T'); INSERT INTO line_accounts(id,channel_id,name,channel_access_token,channel_secret,tenant_id) VALUES('a1','c1','店A','','','t1');",
  );
});

afterEach(() => {
  db.raw.close();
});

it('90日後の縮小で監査書き込みが失敗したときは縮小も巻き戻し、再実行で縮小と匿名監査をそろえて確定する', async () => {
  const insert = db.raw.prepare(
    `INSERT INTO instagram_outbound_messages
      (idempotency_key,line_account_id,instagram_id,sender_id,staff_id,content,status,meta_message_id,created_at,resolved_by_staff_id,resolved_at,resolution_kind,resolution_evidence)
      VALUES (?,'a1','20',?,'staff-private','顧客の氏名入り返信本文',?,'mid-private','2020-01-01T00:00:00.000Z','staff-resolver','2020-01-01T00:00:00.000Z','reason','自由記述の確認理由と担当者メモ')`,
  );
  for (const status of ['pending', 'unknown', 'not_sent_confirmed', 'sent']) {
    insert.run(status, `sender-${status}`, status);
  }

  db.raw.exec(`CREATE TEMP TRIGGER fail_retention_audit
    BEFORE INSERT ON audit_events
    WHEN NEW.action = 'instagram_outbound.retention_minimized'
    BEGIN
      SELECT RAISE(ABORT, 'audit_write_failed');
    END;`);

  await expect(
    purgeInstagramTransientData(db.db, new Date('2026-12-02T00:00:00.000Z')),
  ).rejects.toThrow('audit_write_failed');

  // 監査書き込み失敗時は縮小・削除も丸ごと巻き戻り、未縮小のまま残る。
  expect(
    db.raw
      .prepare(`SELECT COUNT(*) AS n FROM audit_events WHERE action='instagram_outbound.retention_minimized'`)
      .get(),
  ).toEqual({ n: 0 });
  const beforeRetry = db.raw
    .prepare(`SELECT idempotency_key,status,content,staff_id FROM instagram_outbound_messages ORDER BY status`)
    .all();
  expect(beforeRetry).toHaveLength(4);
  expect(beforeRetry).toContainEqual({
    idempotency_key: 'pending',
    status: 'pending',
    content: '顧客の氏名入り返信本文',
    staff_id: 'staff-private',
  });

  // 障害解消後の再実行で縮小・削除・匿名監査が1回のバッチで確定する。
  db.raw.exec('DROP TRIGGER fail_retention_audit;');
  await purgeInstagramTransientData(db.db, new Date('2026-12-02T00:00:00.000Z'));

  const afterRetry = db.raw
    .prepare(`SELECT idempotency_key,status,content,staff_id FROM instagram_outbound_messages ORDER BY status`)
    .all() as Array<{ idempotency_key: string; status: string; content: string; staff_id: string }>;
  expect(afterRetry).toHaveLength(3);
  expect(afterRetry.every((row) => row.content === '' && row.staff_id === 'redacted')).toBe(true);

  const audits = db.raw
    .prepare(
      `SELECT action,actor_principal_id,line_account_id,target_id,request_trace_id,after_json,reason,retention_class
       FROM audit_events WHERE action='instagram_outbound.retention_minimized'`,
    )
    .all() as Array<Record<string, string | null>>;
  expect(audits).toHaveLength(1);
  expect(audits[0]).toMatchObject({
    action: 'instagram_outbound.retention_minimized',
    actor_principal_id: 'system:retention',
    line_account_id: null,
    target_id: null,
    request_trace_id: null,
    reason: null,
    retention_class: 'security',
  });
  expect(JSON.parse(audits[0]!.after_json ?? '{}')).toEqual({ minimizedCount: 3, deletedSentCount: 1 });
  expect(JSON.stringify(audits[0])).not.toMatch(/顧客|氏名|自由記述|staff-private|staff-resolver|sender-|mid-private/);
});
