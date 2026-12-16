import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createTestD1, type SqliteD1 } from '../test-utils/d1-sqlite.js';
import { pullInstagramDms } from './instagram-dm-pull.js';
import { encryptInstagramCredential, purgeInstagramTransientData } from './instagram.js';

let db: SqliteD1;

beforeEach(() => {
  db = createTestD1();
  db.raw.exec(
    "INSERT INTO tenants(id,name) VALUES('t1','T'); INSERT INTO line_accounts(id,channel_id,name,channel_access_token,channel_secret,tenant_id) VALUES('a1','c1','店A','','','t1');",
  );
});

afterEach(() => {
  db.raw.close();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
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

it('古い未解決または匿名化済みの送信が残っていても、90日を超えた送り主プロフィールは消去し二重送信防止の記録だけを残す', async () => {
  const now = new Date('2026-12-15T00:00:00.000Z');
  const oldAt = '2026-08-01T00:00:00.000Z';
  const recentAt = '2026-12-14T12:00:00.000Z';

  // 1. 古い未解決の送信が残っている送り主（匿名化前の unknown と匿名化済みの not_sent_confirmed）
  db.raw
    .prepare(
      `INSERT INTO instagram_outbound_messages
        (idempotency_key,line_account_id,instagram_id,sender_id,staff_id,content,status,meta_message_id,created_at,resolved_by_staff_id,resolved_at,resolution_kind,resolution_evidence)
       VALUES
        ('k-unknown','a1','20','9301','staff-1','古い本文','unknown',NULL,?,NULL,NULL,NULL,NULL),
        ('k-redacted','a1','20','9302','redacted','','not_sent_confirmed',NULL,?,'redacted',?,'reason','redacted_after_retention')`,
    )
    .run(oldAt, oldAt, oldAt);

  // 2. 90日以内の現役メッセージがある送り主
  db.raw
    .prepare(
      `INSERT INTO instagram_messages
        (id,line_account_id,instagram_id,sender_id,recipient_id,content,attachments_json,received_at,created_at)
       VALUES ('m-recent','a1','20','9303','20','最近の問い合わせ','[]',?,?)`,
    )
    .run(recentAt, recentAt);

  // 送り主プロフィール：9301 は updated_at も 90日超、9302 は写真取り直しで updated_at だけ直近だが会話メッセージ自体はすべて 90日超、9303 は現役
  const insertProfile = db.raw.prepare(
    `INSERT INTO instagram_sender_profiles
      (line_account_id,instagram_id,sender_id,username,name,picture_url,picture_fetched_at,updated_at)
     VALUES ('a1','20',?,?,?,?,?,?)`,
  );
  insertProfile.run('9301', 'old_unresolved_1', '古い顧客1', 'https://cdn.example.test/old1.jpg', oldAt, oldAt);
  insertProfile.run('9302', 'old_unresolved_2', '古い顧客2', 'https://cdn.example.test/old2.jpg', recentAt, recentAt);
  insertProfile.run('9303', 'active_customer', '現役顧客', 'https://cdn.example.test/active.jpg', recentAt, recentAt);

  await purgeInstagramTransientData(db.db, now);

  // 二重送信防止の未解決記録は残る
  expect(
    db.raw.prepare('SELECT sender_id, status FROM instagram_outbound_messages ORDER BY sender_id').all(),
  ).toEqual([
    { sender_id: '9301', status: 'unknown' },
    { sender_id: '9302', status: 'not_sent_confirmed' },
  ]);

  // 90日を超えた会話の送り主プロフィール（9301・9302）は消え、現役（9303）だけが残る
  expect(
    db.raw.prepare('SELECT sender_id, username FROM instagram_sender_profiles ORDER BY sender_id').all(),
  ).toEqual([{ sender_id: '9303', username: 'active_customer' }]);

  // その後の会話同期でも、90日を超えた未解決送信だけの送り主プロフィールは再取得しない
  const key = btoa('x'.repeat(32));
  const encrypted = await encryptInstagramCredential('token_mock', key);
  const expiresAt = '2027-01-15T00:00:00.000Z';
  const scopes = 'instagram_business_basic,instagram_business_content_publish,instagram_business_manage_messages';
  db.raw
    .prepare(
      `INSERT INTO instagram_connections
        (id,line_account_id,page_id,instagram_id,page_name,username,page_token_encrypted,user_token_encrypted,expires_at,refreshed_at,connected_by,version,scopes,sort_order)
       VALUES ('igc-1','a1','20','20','店A','shop_a',?,?,?,?,'admin-1',1,?,0)`,
    )
    .run(encrypted, encrypted, expiresAt, recentAt, scopes);
  const fetchMock = vi.fn(async (input: URL | RequestInfo) => {
    const url = new URL(String(input));
    if (url.pathname.endsWith('/conversations')) return Response.json({ data: [] });
    return Response.json({ id: url.pathname.split('/').pop(), username: 'should_not_refetch' });
  });
  vi.stubGlobal('fetch', fetchMock);
  await pullInstagramDms(
    db.db,
    { appId: '200', appSecret: 's', redirectUri: 'https://worker.test/cb', version: 'v24.0', encryptionKey: key },
    { id: 'igc-1', version: 1, line_account_id: 'a1', instagram_id: '20', user_token_encrypted: encrypted, expires_at: expiresAt, scopes },
    now.getTime(),
  );
  expect(fetchMock).toHaveBeenCalledTimes(1);
  expect(
    db.raw.prepare('SELECT sender_id, username FROM instagram_sender_profiles ORDER BY sender_id').all(),
  ).toEqual([{ sender_id: '9303', username: 'active_customer' }]);
});
