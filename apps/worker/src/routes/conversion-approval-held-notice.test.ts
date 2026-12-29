/*
 * 承認の知らせを「後の処理が済むまで待っている」記録（待ちの行）の守り。
 *
 * 実DB（better-sqlite3 + bootstrap.sql）に実物の conversions ルートを当てる。モックは LINE 通知と staff の注入だけ。
 *   - 待ちの行は送信失敗の一覧に出さない
 *   - 却下・まとめて却下で、その成果の待ちの行だけを消し、送った・送信中・分からないの記録は残す
 *   - 待ちの行は承認の保存と同じまとまりで書き、書けなければ承認ごと戻る
 *   - 紹介者の店を変えても、直す入口が残り、知らせは今の店から1通だけ
 */
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { Hono } from 'hono';
import { createTestD1, insertFriend, type SqliteD1 } from '../test-utils/d1-sqlite.js';
import type { Env } from '../worker-env.js';
import type { AuthenticatedStaff } from '../middleware/auth/principal/auth.js';
import { listOutboundSendFailures } from '../services/outbound-idempotency.js';

const notifyAffiliateApproval = vi.fn().mockResolvedValue(undefined);
vi.mock('../services/affiliate-notifier.js', () => ({ notifyAffiliateApproval }));

const { conversions } = await import('./conversions.js');

const WAITING = 'APPROVAL_NOTICE_WAITING';
const TS = '2026-09-01T00:00:00.000Z';
let sqlite: SqliteD1;

const owner: AuthenticatedStaff = {
  id: 'owner-1', name: '統括1のオーナー', role: 'owner', readOnly: false, tenantId: 'tenant-1',
};

function app(db: D1Database = sqlite.db) {
  const instance = new Hono<Env>();
  instance.use('*', async (c, next) => {
    c.env = { DB: db } as Env['Bindings'];
    c.set('staff', owner);
    await next();
  });
  instance.route('/', conversions);
  return instance;
}

const patch = (eventId: string, body: unknown, db?: D1Database) => app(db).request(`/api/conversions/events/${eventId}/approval`, {
  method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
});
const bulk = (items: unknown) => app().request('/api/conversions/approvals/bulk', {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ items }),
});
const approve = (id = 'ev-1') => patch(id, { status: 'approved', expectedStatus: 'pending' });
const redo = (id = 'ev-1') => patch(id, { status: 'approved', expectedStatus: 'approved' });

async function flag(id = 'ev-1') {
  const list = await app().request('/api/conversions/approvals?status=approved');
  const body = (await list.json()) as { data: { eventId: string; offerActionsIncomplete: boolean }[] };
  return body.data.find((row) => row.eventId === id)?.offerActionsIncomplete;
}

const rows = (sql: string, ...binds: unknown[]) => sqlite.raw.prepare(sql).all(...binds as never[]) as Record<string, unknown>[];
const waitingRows = () => rows(`SELECT resource_id, line_account_id FROM outbound_send_requests WHERE failure_code = ? ORDER BY resource_id`, WAITING);
const approvedAt = (id = 'ev-1') => (sqlite.raw.prepare(`SELECT approved_at AS at FROM conversion_events WHERE id = ?`).get(id) as { at: string | null }).at;

function seed(): void {
  const raw = sqlite.raw;
  raw.prepare(`INSERT INTO tenants (id, name) VALUES ('tenant-1', '統括1')`).run();
  for (const id of ['acc-1', 'acc-2']) {
    raw.prepare(
      `INSERT INTO line_accounts (id, channel_id, name, channel_access_token, channel_secret, is_active, tenant_id)
       VALUES (?, ?, ?, 'token', 'secret', 1, 'tenant-1')`,
    ).run(id, `channel-${id}`, id);
  }
  raw.prepare(
    `INSERT INTO staff_members (id, name, role, api_key, tenant_id, account_scope, permission_keys)
     VALUES ('owner-1', '統括1のオーナー', 'owner', 'key-owner-1', 'tenant-1', 'all', '[]')`,
  ).run();
  raw.prepare(`INSERT INTO conversion_points (id, name, event_type, line_account_id) VALUES ('cp-1', '購入', 'purchase', 'acc-1')`).run();
  insertFriend(raw, 'fr-1', { line_account_id: 'acc-1' });
  raw.prepare(
    `INSERT INTO affiliates (id, name, code, tenant_id, line_account_id, notify_on_conversion)
     VALUES ('aff-1', '紹介者1', 'CODE1', 'tenant-1', 'acc-1', 1)`,
  ).run();
  // 消えたタグを結んだ案件。承認すると案件の動作で止まり、知らせは待ちになる。
  raw.prepare(
    `INSERT INTO affiliate_offers (id, name, reward_amount, reward_miles, mileage_program_id, line_account_id, tag_id, is_active, created_at)
     VALUES ('off-1', '案件-1', 1000, 0, 'default', 'acc-1', 'tag-missing', 1, ?)`,
  ).run(TS);
  raw.prepare(
    `INSERT INTO affiliate_links (id, affiliate_id, ref_code, label, line_account_id, offer_id, is_active, created_at)
     VALUES ('link-1', 'aff-1', 'REF-OK', 'REF-OK', 'acc-1', 'off-1', 1, ?)`,
  ).run(TS);
  for (const id of ['ev-1', 'ev-2']) {
    raw.prepare(
      `INSERT INTO conversion_events (id, conversion_point_id, friend_id, affiliate_id, attributed_ref_code, created_at)
       VALUES (?, 'cp-1', 'fr-1', 'aff-1', 'REF-OK', ?)`,
    ).run(id, TS);
  }
}

/** 同じ成果の前の版の、送った・送信中・分からない・断られた記録。待ちの行ではないので、どの操作でも消えてはいけない。 */
function seedSentRecords(eventId = 'ev-1'): void {
  const insert = sqlite.raw.prepare(
    `INSERT INTO outbound_send_requests (idempotency_key, channel, resource_id, payload_hash, line_account_id, status, response_id, failure_code,
        attempt_count, retryable, last_failed_at, lease_token, lease_expires_at, created_at, updated_at, completed_at)
     VALUES (?, 'line', ?, 'h', 'acc-1', ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const rowsToKeep = [
    ['succeeded', null], ['in_progress', null], ['unknown', 'LINE_DELIVERY_UNKNOWN'], ['failed', 'LINE_REQUEST_REJECTED'],
  ] as const;
  rowsToKeep.forEach(([status, code], i) => insert.run(
    `keep-${eventId}-${status}`, `affiliate-approval:${eventId}:2026-08-0${i + 1}T00:00:00.000+09:00`, status,
    status === 'succeeded' ? 'r' : null, code, status === 'failed' ? 1 : 0, code ? TS : null,
    status === 'in_progress' ? 't' : null, status === 'in_progress' ? '2026-12-31T00:00:00.000Z' : null, TS, TS,
    status === 'succeeded' ? TS : null,
  ));
}
const keptRecords = () => rows(`SELECT idempotency_key FROM outbound_send_requests WHERE idempotency_key LIKE 'keep-%' ORDER BY idempotency_key`).length;

beforeEach(() => {
  vi.clearAllMocks();
  notifyAffiliateApproval.mockResolvedValue(undefined);
  sqlite = createTestD1();
  seed();
});

describe('待ちの行を送信失敗の一覧に出さない', () => {
  test('承認の知らせの待ちも、支払明細の知らせの待ちも、送信失敗の一覧には出ない。本当の失敗は出る', async () => {
    expect((await approve()).status).toBe(422);
    expect(waitingRows()).toHaveLength(1);
    sqlite.raw.prepare(
      `INSERT INTO outbound_send_requests (idempotency_key, channel, resource_id, payload_hash, line_account_id, status, failure_code,
          attempt_count, retryable, last_failed_at, created_at, updated_at)
       VALUES ('statement-pending', 'line', 'affiliate-statement:st-1', 'h', 'acc-1', 'failed', 'STATEMENT_NOTICE_PENDING', 1, 1, ?, ?, ?),
              ('real-failure', 'line', 'broadcast:b-1', 'h', 'acc-1', 'failed', 'LINE_REQUEST_REJECTED', 1, 0, ?, ?, ?)`,
    ).run(TS, TS, TS, TS, TS, TS);
    const failures = await listOutboundSendFailures(sqlite.db, { lineAccountId: 'acc-1', limit: 50 });
    expect(failures.map((row) => row.idempotencyKey)).toEqual(['real-failure']);
  });
});

describe('判断が変わった成果の待ちの行を消す', () => {
  test('却下を確定すると、その成果の待ちの行だけが消え、ほかの成果の待ちの行と、送った・送信中・分からない記録は残る', async () => {
    seedSentRecords();
    expect((await approve('ev-2')).status).toBe(422);
    expect((await approve()).status).toBe(422);
    expect(waitingRows()).toHaveLength(2);
    const res = await patch('ev-1', { status: 'rejected', expectedStatus: 'approved' });
    expect(res.status).toBe(200);
    expect(waitingRows().map((row) => String(row.resource_id))).toEqual([`affiliate-approval:ev-2:${approvedAt('ev-2')}`]);
    expect(keptRecords()).toBe(4);
  });

  test('却下済みをもう一度却下した時も、残っていた待ちの行を消す', async () => {
    expect((await approve()).status).toBe(422);
    const held = waitingRows();
    sqlite.raw.prepare(`UPDATE conversion_events SET approval_status = 'rejected' WHERE id = 'ev-1'`).run();
    expect(waitingRows()).toEqual(held);
    expect((await patch('ev-1', { status: 'rejected', expectedStatus: 'rejected' })).status).toBe(200);
    expect(waitingRows()).toEqual([]);
  });

  test('まとめて却下でも、その成果の待ちの行を消し、送った記録は残す', async () => {
    seedSentRecords();
    expect((await approve()).status).toBe(422);
    const res = (await (await bulk([{ id: 'ev-1', status: 'rejected', expectedStatus: 'approved' }])).json()) as { data: { succeeded: string[] } };
    expect(res.data.succeeded).toEqual(['ev-1']);
    expect(waitingRows()).toEqual([]);
    expect(keptRecords()).toBe(4);
  });

  test('却下の後に認め直すと、前の版の待ちの行は残らず、今の版の待ちの行だけがある', async () => {
    expect((await approve()).status).toBe(422);
    expect((await patch('ev-1', { status: 'rejected', expectedStatus: 'approved' })).status).toBe(200);
    expect((await patch('ev-1', { status: 'approved', expectedStatus: 'rejected' })).status).toBe(422);
    expect(waitingRows().map((row) => String(row.resource_id))).toEqual([`affiliate-approval:ev-1:${approvedAt()}`]);
  });
});

describe('待ちの行を承認の保存と同じまとまりで書く', () => {
  const failHold = () => sqlite.raw.exec(
    `CREATE TEMP TRIGGER fail_hold BEFORE INSERT ON outbound_send_requests WHEN NEW.failure_code = '${WAITING}'
     BEGIN SELECT RAISE(ABORT, 'hold_failed'); END;`,
  );

  test('待ちの行が書けなければ、承認も報酬の記録も保存されない。直ってから押すと、承認と待ちの行が揃う', async () => {
    failHold();
    const res = await approve();
    expect(res.status).toBeGreaterThanOrEqual(500);
    expect(rows(`SELECT approval_status, approved_at FROM conversion_events WHERE id = 'ev-1'`)).toEqual([{ approval_status: null, approved_at: null }]);
    expect(rows(`SELECT id FROM affiliate_reward_entries WHERE conversion_event_id = 'ev-1'`)).toEqual([]);
    sqlite.raw.exec(`DROP TRIGGER fail_hold`);
    expect((await approve()).status).toBe(422);
    expect(waitingRows().map((row) => String(row.resource_id))).toEqual([`affiliate-approval:ev-1:${approvedAt()}`]);
    expect(await flag()).toBe(true);
  });

  test('まとめて承認でも、待ちの行が書けなければその成果は承認されず、失敗として返る', async () => {
    failHold();
    const res = (await (await bulk([{ id: 'ev-1', status: 'approved', expectedStatus: 'pending' }])).json()) as { data: { succeeded: string[]; failed: { id: string }[] } };
    expect(res.data.succeeded).toEqual([]);
    expect(res.data.failed.map((item) => item.id)).toEqual(['ev-1']);
    expect(rows(`SELECT approval_status FROM conversion_events WHERE id = 'ev-1'`)).toEqual([{ approval_status: null }]);
  });

  test('承認済みをもう一度押して待ちの行の書き込みが落ちても、元の待ちの行は残り、入口も消えない', async () => {
    expect((await approve()).status).toBe(422);
    failHold();
    sqlite.raw.prepare(`UPDATE affiliate_offers SET tag_id = NULL WHERE id = 'off-1'`).run();
    await redo();
    expect(waitingRows()).toHaveLength(1);
    expect(await flag()).toBe(true);
    expect(notifyAffiliateApproval).not.toHaveBeenCalled();
  });

  test('版を決めた後に、ほかの人が承認して知らせを送り、却下へ戻していたら、決めた版では書かずに競合として返す', async () => {
    sqlite.raw.prepare(`UPDATE conversion_events SET approval_status = 'rejected', approved_at = '2026-09-01T00:00:00.000+09:00' WHERE id = 'ev-1'`).run();
    const inner = sqlite.db;
    const racing = {
      prepare(sql: string) {
        const statement = inner.prepare(sql);
        if (!sql.includes('AS decided_at')) return statement;
        return {
          bind: (...args: unknown[]) => {
            const bound = statement.bind(...args);
            return {
              first: async () => {
                const row = await bound.first<{ decided_at: string }>();
                // 版を決めた直後に、ほかの人がその版で承認して知らせを送り、却下へ戻した。
                sqlite.raw.prepare(`UPDATE conversion_events SET approved_at = '2026-12-01T00:00:00.000+09:00', approval_notified_generation = ? WHERE id = 'ev-1'`)
                  .run(row?.decided_at ?? null);
                return row;
              },
            };
          },
        };
      },
      batch: (statements: D1PreparedStatement[]) => inner.batch(statements),
    } as unknown as D1Database;
    const res = await patch('ev-1', { status: 'approved', expectedStatus: 'rejected' }, racing);
    expect(res.status).toBe(409);
    expect(rows(`SELECT approval_status, approved_at FROM conversion_events WHERE id = 'ev-1'`))
      .toEqual([{ approval_status: 'rejected', approved_at: '2026-12-01T00:00:00.000+09:00' }]);
    expect(waitingRows()).toEqual([]);
  });

  test('知らせを受け取らない紹介者では、待ちの行を作らない', async () => {
    sqlite.raw.prepare(`UPDATE affiliates SET notify_on_conversion = 0 WHERE id = 'aff-1'`).run();
    expect((await approve()).status).toBe(422);
    expect(waitingRows()).toEqual([]);
  });

  test('はじめて送る時、待ちの行は1回目の送信として数え直す', async () => {
    expect((await approve()).status).toBe(422);
    sqlite.raw.prepare(`UPDATE outbound_send_requests SET created_at = '2026-01-01T00:00:00.000Z' WHERE failure_code = ?`).run(WAITING);
    sqlite.raw.prepare(`UPDATE affiliate_offers SET tag_id = NULL WHERE id = 'off-1'`).run();
    expect((await redo()).status).toBe(200);
    expect(notifyAffiliateApproval).toHaveBeenCalledTimes(1);
    const [sent] = rows(`SELECT status, attempt_count, created_at FROM outbound_send_requests WHERE resource_id = ?`, `affiliate-approval:ev-1:${approvedAt()}`);
    expect(sent).toMatchObject({ status: 'succeeded', attempt_count: 1 });
    expect(String(sent?.created_at)).not.toBe('2026-01-01T00:00:00.000Z');
  });
});

describe('紹介者の店を変えた時', () => {
  test('待ちの行があれば直す入口が残り、案件を整えて押すと、知らせは今の店の記録で1通だけ', async () => {
    expect((await approve()).status).toBe(422);
    sqlite.raw.prepare(`UPDATE affiliates SET line_account_id = 'acc-2' WHERE id = 'aff-1'`).run();
    sqlite.raw.prepare(`UPDATE affiliate_offers SET tag_id = NULL WHERE id = 'off-1'`).run();
    expect(await flag()).toBe(true);
    expect((await redo()).status).toBe(200);
    expect(notifyAffiliateApproval).toHaveBeenCalledTimes(1);
    expect(rows(`SELECT status, line_account_id FROM outbound_send_requests WHERE resource_id = ?`, `affiliate-approval:ev-1:${approvedAt()}`))
      .toEqual([{ status: 'succeeded', line_account_id: 'acc-2' }]);
    expect((await redo()).status).toBe(200);
    expect(notifyAffiliateApproval).toHaveBeenCalledTimes(1);
    expect(await flag()).toBe(false);
  });

  test('今の店で送り先が分からない時は、送らずに「届いたか分からない」として残し、送り直さない', async () => {
    expect((await approve()).status).toBe(422);
    sqlite.raw.prepare(`UPDATE affiliate_offers SET tag_id = NULL WHERE id = 'off-1'`).run();
    notifyAffiliateApproval.mockResolvedValue('recipient_unknown');
    const res = await redo();
    expect(res.status).toBe(200);
    expect(((await res.json()) as { data: { notice?: string } }).data.notice).toContain('届いたか');
    expect(rows(`SELECT status FROM outbound_send_requests WHERE resource_id = ?`, `affiliate-approval:ev-1:${approvedAt()}`)).toEqual([{ status: 'unknown' }]);
    await redo();
    expect(notifyAffiliateApproval).toHaveBeenCalledTimes(1);
  });
});

describe('送信権を取れなかった時の今の状態', () => {
  test('待ちの行は「断られた」とは読まない', async () => {
    expect((await approve()).status).toBe(422);
    // 送信の印だけが今の版に付き、記録は待ちのまま残った形。
    sqlite.raw.prepare(`UPDATE conversion_events SET approval_notified_generation = approved_at WHERE id = 'ev-1'`).run();
    sqlite.raw.prepare(`UPDATE affiliate_offers SET tag_id = NULL WHERE id = 'off-1'`).run();
    const res = await redo();
    const body = (await res.json()) as { code?: string };
    expect(body.code).not.toBe('approval_notice_incomplete');
    expect(notifyAffiliateApproval).not.toHaveBeenCalled();
  });
});
