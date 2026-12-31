import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { Hono } from 'hono';
import type { StaffRole } from '../middleware/auth/principal/auth.js';
import type { Env } from '../worker-env.js';
import { createTestD1, type SqliteD1 } from '../test-utils/d1-sqlite.js';
import { chats } from './chats.js';
import { buildOldestLineUnansweredQuery } from './chats-operators-handlers.js';

const NOW = Date.parse('2026-09-13T12:00:00.000Z');
let db: SqliteD1;

beforeEach(() => {
  vi.spyOn(Date, 'now').mockReturnValue(NOW);
  db = createTestD1();
  db.raw.prepare(`INSERT INTO line_accounts (id, channel_id, name, channel_access_token, channel_secret)
    VALUES ('account-a', 'channel-a', '見本 本店', 'token-a', 'secret-a'),
           ('account-b', 'channel-b', '見本 支店', 'token-b', 'secret-b')`).run();
});

afterEach(() => {
  db.raw.close();
  vi.restoreAllMocks();
});

function app(actor = 'owner-1', role: StaffRole | 'viewer' = 'owner') {
  const hono = new Hono<Env>();
  hono.use('*', async (c, next) => {
    c.set('staff', { id: actor, name: actor, role: role as StaffRole, readOnly: role === 'viewer' });
    await next();
  });
  hono.route('/', chats);
  return hono;
}

function seedLine(
  id: string,
  options: {
    accountId?: string;
    assignee?: string | null;
    ageMs?: number;
    read?: boolean;
    status?: string;
    name?: string;
    content?: string;
    actor?: string;
  } = {},
) {
  const at = new Date(NOW - (options.ageMs ?? 30 * 60_000)).toISOString();
  const accountId = options.accountId ?? 'account-a';
  const status = options.status ?? 'unread';
  db.raw.prepare('INSERT INTO friends(id, line_user_id, display_name, line_account_id) VALUES (?, ?, ?, ?)')
    .run(id, id, options.name ?? id, accountId);
  db.raw.prepare(`INSERT INTO chats(id, friend_id, operator_id, status, last_message_at, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)`)
    .run(`chat-${id}`, id, options.assignee ?? null, status, at, at, at);
  db.raw.prepare(`INSERT INTO messages_log(id, friend_id, line_account_id, direction, message_type, content, created_at)
    VALUES (?, ?, ?, 'incoming', 'text', ?, ?)`)
    .run(`msg-${id}`, id, accountId, options.content ?? `本文-${id}`, at);
  if (options.read) {
    db.raw.prepare(`INSERT INTO inbox_staff_reads(staff_id, channel, conversation_id, last_read_at, updated_at)
      VALUES (?, 'line', ?, ?, ?)`)
      .run(options.actor ?? 'owner-1', id, new Date(NOW).toISOString(), new Date(NOW).toISOString());
  }
}

function seedStoreEmail(
  threadId: string,
  options: {
    accountId?: string;
    connectionId?: string;
    ageMs?: number;
    status?: string;
    customerName?: string;
    body?: string;
  } = {},
) {
  const accountId = options.accountId ?? 'account-a';
  const connectionId = options.connectionId ?? `conn-${accountId}`;
  const at = new Date(NOW - (options.ageMs ?? 30 * 60_000)).toISOString();
  db.raw.prepare(`INSERT OR IGNORE INTO account_email_connections
    (id, account_id, address, mailbox, status, created_at)
    VALUES (?, ?, ?, ?, 'connected', ?)`)
    .run(connectionId, accountId, `forward-${accountId}@inbox.example.test`, `${accountId}@example.test`, at);
  db.raw.prepare(`INSERT INTO account_email_threads
    (id, connection_id, customer_email, customer_name, subject, status, revision, last_message_at)
    VALUES (?, ?, ?, ?, ?, ?, 1, ?)`)
    .run(
      threadId,
      connectionId,
      `${threadId}@customer.test`,
      options.customerName ?? threadId,
      `件名-${threadId}`,
      options.status ?? 'unread',
      at,
    );
  db.raw.prepare(`INSERT INTO account_email_messages
    (id, thread_id, dedup_key, direction, subject, body_text, created_at)
    VALUES (?, ?, ?, 'incoming', ?, ?, ?)`)
    .run(
      `em-${threadId}`,
      threadId,
      `dedup-${threadId}`,
      `件名-${threadId}`,
      options.body ?? `メール本文-${threadId}`,
      at,
    );
  if (options.status && options.status !== 'unread') {
    db.raw.prepare('UPDATE account_email_threads SET status = ? WHERE id = ?').run(options.status, threadId);
  }
}

function seedInstagram(
  senderId: string,
  options: {
    accountId?: string;
    instagramId?: string;
    ageMs?: number;
    replied?: boolean;
    content?: string;
  } = {},
) {
  const accountId = options.accountId ?? 'account-a';
  const instagramId = options.instagramId ?? 'ig-biz-1';
  const at = new Date(NOW - (options.ageMs ?? 30 * 60_000)).toISOString();
  db.raw.prepare(`INSERT OR IGNORE INTO instagram_connections
    (line_account_id, page_id, instagram_id, page_name, username, page_token_encrypted, user_token_encrypted, scopes, expires_at, refreshed_at, connected_by)
    VALUES (?, ?, ?, '見本店舗', 'sample_shop', 'enc-page', 'enc-user', 'instagram_business_basic,instagram_business_manage_messages', ?, ?, 'owner-1')`)
    .run(accountId, `page-${accountId}`, instagramId, new Date(NOW + 86400_000).toISOString(), at);
  db.raw.prepare(`INSERT INTO instagram_messages
    (id, line_account_id, instagram_id, sender_id, recipient_id, content, attachments_json, received_at, created_at)
    VALUES (?, ?, ?, ?, ?, ?, '[]', ?, ?)`)
    .run(`igm-${senderId}`, accountId, instagramId, senderId, instagramId, options.content ?? `IG-${senderId}`, at, at);
  if (options.replied) {
    const sentAt = new Date(NOW - Math.max(1_000, (options.ageMs ?? 30 * 60_000) - 60_000)).toISOString();
    db.raw.prepare(`INSERT INTO instagram_outbound_messages
      (idempotency_key, line_account_id, instagram_id, sender_id, staff_id, content, status, sent_at, created_at)
      VALUES (?, ?, ?, ?, 'owner-1', '返信済み', 'sent', ?, ?)`)
      .run(`igo-${senderId}`, accountId, instagramId, senderId, sentAt, sentAt);
  }
}

async function fetchOldest(
  filters: Record<string, string> = {},
  actor = 'owner-1',
  role: 'owner' | 'admin' | 'staff' | 'viewer' = 'owner',
) {
  const qs = new URLSearchParams(filters).toString();
  const res = await app(actor, role).request(`/api/chats/oldest-unanswered${qs ? `?${qs}` : ''}`, {}, { DB: db.db });
  return {
    status: res.status,
    body: await res.json() as { success: boolean; error?: string; data?: Record<string, unknown> | null },
  };
}

describe('GET /api/chats/oldest-unanswered', () => {
  test('400件を超える会話があっても全件から最も古い未返信1件を返し、対応済みは除外する', async () => {
    const insertTx = db.raw.transaction(() => {
      for (let i = 1; i <= 450; i++) {
        seedLine(`friend-${String(i).padStart(3, '0')}`, {
          ageMs: i * 60_000,
          status: i <= 420 ? 'in_progress' : 'unread',
          name: `お客さま${i}`,
        });
      }
      // 最も古いが既に対応済みの会話は選ばない
      seedLine('friend-resolved-oldest', {
        ageMs: 900 * 60_000,
        status: 'resolved',
        name: '対応済み最古',
      });
    });
    insertTx();

    const { status, body } = await fetchOldest({ lineAccountId: 'account-a', channel: 'line' });
    expect(status).toBe(200);
    expect(body.success).toBe(true);
    expect(body.data).toMatchObject({
      id: 'friend-450',
      friendId: 'friend-450',
      channel: 'line',
      friendName: 'お客さま450',
      status: 'unread',
      lineAccountId: 'account-a',
    });
  });

  test('3経路（LINE・メール・Instagram）を横断して最も古い未返信を選び、経路指定時はその経路だけを返す', async () => {
    seedLine('line-1', { ageMs: 2 * 3600_000, name: 'LINE相手' });
    seedStoreEmail('mail-1', { ageMs: 5 * 3600_000, customerName: 'メール相手' });
    seedInstagram('ig-replied', { ageMs: 8 * 3600_000, replied: true });
    seedInstagram('ig-unanswered', { ageMs: 6 * 3600_000 });

    const all = await fetchOldest({ lineAccountId: 'account-a', channel: 'all' });
    expect(all.status).toBe(200);
    expect(all.body.data).toMatchObject({
      channel: 'instagram',
      friendId: 'ig-unanswered',
      lineAccountId: 'account-a',
    });

    const emailOnly = await fetchOldest({ lineAccountId: 'account-a', channel: 'email' });
    expect(emailOnly.body.data).toMatchObject({
      channel: 'email',
      threadId: 'mail-1',
      friendName: 'メール相手',
    });

    const lineOnly = await fetchOldest({ lineAccountId: 'account-a', channel: 'line' });
    expect(lineOnly.body.data).toMatchObject({
      channel: 'line',
      id: 'line-1',
      friendName: 'LINE相手',
    });
  });

  test('店舗範囲・担当者・検索語・未読絞り込みを一覧と同じ規則で適用し、権限外の店舗は404にする', async () => {
    seedLine('store-a-old', { accountId: 'account-a', ageMs: 3 * 3600_000, assignee: 'op-1', read: true, actor: 'scoped-staff' });
    seedLine('store-a-unread', { accountId: 'account-a', ageMs: 2 * 3600_000, assignee: 'op-1', read: false, content: '配送の相談' });
    seedLine('store-b-older', { accountId: 'account-b', ageMs: 10 * 3600_000, assignee: 'op-1' });

    db.raw.prepare(
      `INSERT INTO staff_members (id, name, role, api_key, tenant_id, account_scope)
       VALUES ('scoped-staff', '店舗A担当', 'staff', 'key-1', NULL, 'accounts')`,
    ).run();
    db.raw.prepare(
      'INSERT INTO staff_account_scopes (staff_id, line_account_id, created_at) VALUES (?, ?, ?)',
    ).run('scoped-staff', 'account-a', new Date(NOW).toISOString());

    // 店舗指定なしでも許可された account-a の範囲だけを返す（account-b のより古い未返信は漏れない）
    const scopedAll = await fetchOldest({ channel: 'all' }, 'scoped-staff', 'staff');
    expect(scopedAll.status).toBe(200);
    expect(scopedAll.body.data?.id).toBe('store-a-old');

    // 未読のみ指定時は既読の store-a-old を飛ばして store-a-unread を返す
    const unreadOnly = await fetchOldest({ channel: 'line', unreadOnly: '1' }, 'scoped-staff', 'staff');
    expect(unreadOnly.body.data?.id).toBe('store-a-unread');

    // 検索語・担当者の絞り込み
    const queried = await fetchOldest({ channel: 'line', operatorId: 'op-1', q: '配送' }, 'scoped-staff', 'staff');
    expect(queried.body.data?.id).toBe('store-a-unread');

    const unmatchedAssignee = await fetchOldest({ channel: 'line', operatorId: 'op-other' }, 'scoped-staff', 'staff');
    expect(unmatchedAssignee.body.data).toBeNull();

    // 権限外の店舗指定は 404
    const forbiddenStore = await fetchOldest({ lineAccountId: 'account-b' }, 'scoped-staff', 'staff');
    expect(forbiddenStore.status).toBe(404);

    // viewer ロールは受信箱操作対象外（403）
    const viewerRes = await fetchOldest({ lineAccountId: 'account-a' }, 'viewer-1', 'viewer');
    expect(viewerRes.status).toBe(403);
  });

  test('読み取り専用で動作し、DBへの書き込みを一切行わない', async () => {
    seedLine('line-readonly', { ageMs: 3600_000 });
    const beforeChanges = db.raw.prepare('SELECT total_changes() AS total').get() as { total: number };
    const res = await fetchOldest({ lineAccountId: 'account-a', channel: 'all' });
    const afterChanges = db.raw.prepare('SELECT total_changes() AS total').get() as { total: number };
    expect(res.status).toBe(200);
    expect(res.body.data?.id).toBe('line-readonly');
    expect(afterChanges.total).toBe(beforeChanges.total);
  });

  test('EXPLAIN QUERY PLAN で実テーブルの全件走査を行わず索引で引ける', () => {
    const singleStore = buildOldestLineUnansweredQuery({
      staffId: 'owner-1',
      lineAccountId: 'account-a',
      allowedAccountIds: ['account-a'],
      canSeeUnassigned: false,
    });
    expect(singleStore).not.toBeNull();
    const planRows = db.raw
      .prepare(`EXPLAIN QUERY PLAN ${singleStore!.sql}`)
      .all(...singleStore!.bindings) as Array<{ detail: string }>;
    const details = planRows.map((row) => row.detail);

    expect(details.some((d) => d.includes('SEARCH c USING INDEX idx_chats_status'))).toBe(true);
    expect(details.some((d) => d.includes('SEARCH f USING') && d.includes('INDEX'))).toBe(true);
    expect(details.some((d) => d.includes('SEARCH m USING') && d.includes('INDEX'))).toBe(true);

    // 実テーブル（chats / friends / messages_log / inbox_staff_reads / staff_members / operators）の全件走査が0件であることを確かめる
    const realTableScans = details.filter((d) =>
      /^SCAN\b/.test(d) && !/^SCAN (candidate|oldest|any_agg|o|rm|json_each)\b/.test(d),
    );
    expect(realTableScans).toEqual([]);
  });

  test('LINE会話内に空白区切りJST・T区切り・Z・+09:00が混在しても実時刻で最新1通を選び、他経路と正しく最古比較する', async () => {
    db.raw
      .prepare('INSERT INTO friends(id, line_user_id, display_name, line_account_id) VALUES (?, ?, ?, ?)')
      .run('review-mixed', 'U-review-mixed', '混在LINE', 'account-a');
    db.raw
      .prepare(
        `INSERT INTO chats(id, friend_id, status, last_message_at, created_at, updated_at)
         VALUES ('chat-review-mixed', 'review-mixed', 'unread', '2026-09-13T10:00:00.000Z', '2026-09-13T10:00:00.000Z', '2026-09-13 20:00:00')`,
      )
      .run();
    // 10:00Z より新しい 10:10Z(T区切りJST)・10:15Z(+09:00表記)・11:00Z(空白区切りJST 20:00:00) が同じ会話内にある
    db.raw
      .prepare(
        `INSERT INTO messages_log(id, friend_id, line_account_id, direction, message_type, content, created_at)
         VALUES ('m-old-z', 'review-mixed', 'account-a', 'incoming', 'text', '10時Zの古い文', '2026-09-13T10:00:00.000Z'),
                ('m-mid-t', 'review-mixed', 'account-a', 'incoming', 'text', '19時10分Tの文', '2026-09-13T19:10:00'),
                ('m-mid-offset', 'review-mixed', 'account-a', 'incoming', 'text', '19時15分+09の文', '2026-09-13T19:15:00+09:00'),
                ('m-new-jst', 'review-mixed', 'account-a', 'incoming', 'text', '20時空白JSTの最新文', '2026-09-13 20:00:00')`,
      )
      .run();

    // メール側は 10:30Z（LINE の最新 11:00Z より古い）
    seedStoreEmail('review-email', { ageMs: 90 * 60_000, customerName: '10時30分メール' });

    const all = await fetchOldest({ lineAccountId: 'account-a', channel: 'all' });
    expect(all.status).toBe(200);
    expect(all.body.data?.id).toBe('email:review-email');

    // LINE単体で引いたときも最新メッセージ本文・時刻が 20:00 JST（11:00Z）の行になり、10:30Z既読に対して未読と判定される
    db.raw
      .prepare(
        `INSERT INTO inbox_staff_reads(staff_id, channel, conversation_id, last_read_at, updated_at)
         VALUES ('owner-1', 'line', 'review-mixed', '2026-09-13T10:30:00.000Z', '2026-09-13T10:30:00.000Z')`,
      )
      .run();
    const lineUnread = await fetchOldest({ lineAccountId: 'account-a', channel: 'line', unreadOnly: '1' });
    expect(lineUnread.status).toBe(200);
    expect(lineUnread.body.data).toMatchObject({
      id: 'review-mixed',
      lastMessageContent: '20時空白JSTの最新文',
      lastMessageAt: '2026-09-13 20:00:00',
      isUnread: true,
    });
  });

  test('メールとInstagramでも会話内の最新1通選出と経路横断比較で空白・T・Z・+09:00を実時刻として扱う', async () => {
    // 1. 店舗メール: thread の last_message_at が古い 09:00Z のままでも、明細に 20:15 JST (11:15Z) があれば 11:15Z として扱う
    db.raw
      .prepare(
        `INSERT INTO account_email_connections (id, account_id, address, mailbox, status, created_at)
         VALUES ('conn-mixed', 'account-a', 'forward@inbox.example.test', 'a@example.test', 'connected', '2026-09-13T08:00:00.000Z')`,
      )
      .run();
    db.raw
      .prepare(
        `INSERT INTO account_email_threads (id, connection_id, customer_email, customer_name, subject, status, revision, last_message_at)
         VALUES ('mail-mixed', 'conn-mixed', 'c@customer.test', '混在メール客', '件名', 'unread', 1, '2026-09-13T09:00:00.000Z')`,
      )
      .run();
    db.raw
      .prepare(
        `INSERT INTO account_email_messages (id, thread_id, dedup_key, direction, subject, body_text, created_at)
         VALUES ('em-1-z', 'mail-mixed', 'd1', 'incoming', '件名', '09時Z本文', '2026-09-13T09:00:00.000Z'),
                ('em-2-plus9', 'mail-mixed', 'd2', 'incoming', '件名', '18時30分+09本文', '2026-09-13T18:30:00+09:00'),
                ('em-3-t', 'mail-mixed', 'd3', 'incoming', '件名', '18時15分T本文', '2026-09-13T18:15:00'),
                ('em-4-space', 'mail-mixed', 'd4', 'incoming', '件名', '20時15分空白最新本文', '2026-09-13 20:15:00')`,
      )
      .run();

    // 2. Instagram A: 18:00 JST (09:00Z) 受信 → 09:30Z 返信済み → 20:30 JST (11:30Z) 再受信（未返信、最新は 11:30Z）
    db.raw
      .prepare(
        `INSERT INTO instagram_connections
         (line_account_id, page_id, instagram_id, page_name, username, page_token_encrypted, user_token_encrypted, scopes, expires_at, refreshed_at, connected_by)
         VALUES ('account-a', 'page-a', 'ig-biz-1', '見本店舗', 'sample_shop', 'enc-page', 'enc-user', 'instagram_business_basic', '2026-09-14T12:00:00.000Z', '2026-09-13T08:00:00.000Z', 'owner-1')`,
      )
      .run();
    db.raw
      .prepare(
        `INSERT INTO instagram_messages
         (id, line_account_id, instagram_id, sender_id, recipient_id, content, attachments_json, received_at, created_at)
         VALUES ('ig-a-1', 'account-a', 'ig-biz-1', 'ig-user-a', 'ig-biz-1', '18時空白受信', '[]', '2026-09-13 18:00:00', '2026-09-13 18:00:00'),
                ('ig-a-2', 'account-a', 'ig-biz-1', 'ig-user-a', 'ig-biz-1', '20時30分空白再受信', '[]', '2026-09-13 20:30:00', '2026-09-13 20:30:00')`,
      )
      .run();
    db.raw
      .prepare(
        `INSERT INTO instagram_outbound_messages
         (idempotency_key, line_account_id, instagram_id, sender_id, staff_id, content, status, sent_at, created_at)
         VALUES ('igo-a-1', 'account-a', 'ig-biz-1', 'ig-user-a', 'owner-1', '09時30分Z返信', 'sent', '', '2026-09-13T09:30:00.000Z')`,
      )
      .run();

    // 3. Instagram B: 19:15 T区切りJST (10:15Z) と 19:45+09:00 (10:45Z) を受信（最新は 10:45Z で、3件の中で最も古い未返信）
    db.raw
      .prepare(
        `INSERT INTO instagram_messages
         (id, line_account_id, instagram_id, sender_id, recipient_id, content, attachments_json, received_at, created_at)
         VALUES ('ig-b-1', 'account-a', 'ig-biz-1', 'ig-user-b', 'ig-biz-1', '19時15分T受信', '[]', '2026-09-13T19:15:00', '2026-09-13T19:15:00'),
                ('ig-b-2', 'account-a', 'ig-biz-1', 'ig-user-b', 'ig-biz-1', '19時45分+09最新受信', '[]', '2026-09-13 19:45:00+09:00', '2026-09-13 19:45:00+09:00')`,
      )
      .run();

    // 全体の最古未返信: Instagram B (10:45Z) < メール (11:15Z) < Instagram A (11:30Z)
    const all = await fetchOldest({ lineAccountId: 'account-a', channel: 'all' });
    expect(all.status).toBe(200);
    expect(all.body.data).toMatchObject({
      channel: 'instagram',
      friendId: 'ig-user-b',
      lastMessageContent: '19時45分+09最新受信',
    });

    // メール単体: 最新1通の本文が空白区切りJST 20:15 (11:15Z) の明細から選ばれる
    const emailOnly = await fetchOldest({ lineAccountId: 'account-a', channel: 'email' });
    expect(emailOnly.status).toBe(200);
    expect(emailOnly.body.data).toMatchObject({
      channel: 'email',
      threadId: 'mail-mixed',
      lastMessageContent: '20時15分空白最新本文',
      lastMessageAt: '2026-09-13 20:15:00',
    });
  });
});
