import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Hono } from 'hono';
import type { Env } from '../../worker-env.js';
import type { AuthenticatedStaff } from '../../middleware/auth/principal/auth.js';
import { createTestD1, insertFriend, type SqliteD1 } from '../../test-utils/d1-sqlite.js';
import { broadcasts } from '../../routes/broadcasts.js';
import { computeDedupBroadcastPreview } from '../../services/dedup-broadcast.js';

const owner: AuthenticatedStaff = { id: 'owner-1', name: 'オーナー', role: 'owner', readOnly: false, tenantId: 'tenant-1' };
const CONFIRM_HEADERS = { 'Content-Type': 'application/json', 'x-confirm-irreversible': 'broadcast-send' };
const AT = '2026-10-01T09:10:00.000+09:00';

function createApp(db: D1Database) {
  const instance = new Hono<Env>();
  instance.use('*', async (c, next) => {
    c.env = { DB: db, LINE_CHANNEL_ACCESS_TOKEN: 'default-token', WORKER_URL: 'https://worker.example' } as Env['Bindings'];
    c.set('staff', owner);
    await next();
  });
  instance.route('/', broadcasts);
  return instance;
}

describe('止まっている店を含む複数アカウント配信の再送', () => {
  let fixture: SqliteD1;

  beforeEach(() => {
    fixture = createTestD1();
    fixture.raw.exec(`
      INSERT INTO tenants (id, name) VALUES ('tenant-1', '統括1');
      INSERT INTO line_accounts (id, channel_id, name, channel_access_token, channel_secret, is_active, tenant_id)
      VALUES
        ('acc-1', 'ch-1', '店舗1', 'tok-1', 'sec-1', 1, 'tenant-1'),
        ('acc-2', 'ch-2', '店舗2', 'tok-2', 'sec-2', 1, 'tenant-1'),
        ('acc-3', 'ch-3', '店舗3', 'tok-3', 'sec-3', 1, 'tenant-1');
    `);
    insertFriend(fixture.raw, 'f1', { line_account_id: 'acc-1' });
    insertFriend(fixture.raw, 'f2', { line_account_id: 'acc-1' });
    insertFriend(fixture.raw, 'f4', { line_account_id: 'acc-2' });
    insertFriend(fixture.raw, 'f5', { line_account_id: 'acc-2' });
    insertFriend(fixture.raw, 'f6', { line_account_id: 'acc-3' });
  });

  afterEach(() => { fixture.raw.close(); });

  async function seedDedup(accounts: string[], claims: Array<[friend: string, account: string, state: string, errorCode: string | null, dispatched: boolean]>) {
    const audience = await computeDedupBroadcastPreview(fixture.db, accounts, accounts);
    fixture.raw.prepare(`
      INSERT INTO broadcasts
        (id, title, message_type, message_content, target_type, account_ids, dedup_priority,
         status, batch_offset, track_links, dedup_progress, send_attempt_no, lock_version, created_at)
      VALUES ('b1', '合同配信', 'text', 'お知らせ', 'multi-account-dedup', ?, ?, 'sent', 0, 0, ?, 1, 2, ?)
    `).run(JSON.stringify(accounts), JSON.stringify(accounts), JSON.stringify({ sentIdentKeys: [], audience }), AT);
    const insert = fixture.raw.prepare(`
      INSERT INTO broadcast_send_claims
        (broadcast_id, friend_id, line_account_id, attempt_no, state, dispatched_at, settled_at, error_code, created_at, updated_at)
      VALUES ('b1', ?, ?, 1, ?, ?, ?, ?, ?, ?)`);
    for (const [friend, account, state, errorCode, dispatched] of claims) {
      insert.run(friend, account, state, dispatched ? AT : null, state === 'claimed' ? null : AT, errorCode, AT, AT);
    }
  }

  const claimOf = (friend: string) => fixture.raw.prepare(
    "SELECT state, error_code, attempt_no FROM broadcast_send_claims WHERE broadcast_id='b1' AND friend_id=?",
  ).get(friend);

  it('止まっている店に押さえたまま送っていない行があっても再送が通り、その行は止めた印になり、止まっている店の失敗は送り直さない', async () => {
    await seedDedup(['acc-1', 'acc-2'], [
      ['f1', 'acc-1', 'sent', null, true],
      ['f2', 'acc-1', 'failed', 'line_http_429', true],
      ['f4', 'acc-2', 'claimed', null, false],
      ['f5', 'acc-2', 'failed', 'line_http_429', true],
    ]);
    fixture.raw.exec("UPDATE line_accounts SET is_active=0 WHERE id='acc-2'");
    const app = createApp(fixture.db);
    const scopeBody = await (await app.request('/api/broadcasts/b1/retry-scope')).json() as { data: { retryScopes: { withoutStopped: { expectedCount: number } } } };
    expect(scopeBody.data.retryScopes.withoutStopped.expectedCount).toBe(1);
    const res = await app.request('/api/broadcasts/b1/retry-failed', {
      method: 'POST', headers: CONFIRM_HEADERS,
      body: JSON.stringify({ expectedVersion: 2, scope: scopeBody.data.retryScopes.withoutStopped }),
    });
    expect(res.status).toBe(202);
    expect(await res.json()).toMatchObject({ retryTargets: 1, attemptNo: 2 });
    expect(claimOf('f2')).toMatchObject({ state: 'claimed', attempt_no: 2 });
    expect(claimOf('f4')).toMatchObject({ state: 'failed', error_code: 'stopped_before_dispatch' });
    expect(claimOf('f5')).toEqual({ state: 'failed', error_code: 'line_http_429', attempt_no: 1 });
  });

  it('確認の後に止まっている店と動いている店が入れ替わり、再送の数が同じままでも409で何も変えない', async () => {
    await seedDedup(['acc-1', 'acc-2', 'acc-3'], [
      ['f1', 'acc-1', 'sent', null, true],
      ['f2', 'acc-1', 'failed', 'line_http_429', true],
      ['f4', 'acc-2', 'sent', null, true],
      ['f5', 'acc-2', 'sent', null, true],
      ['f6', 'acc-3', 'sent', null, true],
    ]);
    fixture.raw.exec("UPDATE line_accounts SET is_active=0 WHERE id='acc-2'");
    const scopeBody = await (await createApp(fixture.db).request('/api/broadcasts/b1/retry-scope')).json() as { data: { retryScopes: { withoutStopped: { expectedCount: number } } } };
    expect(scopeBody.data.retryScopes.withoutStopped.expectedCount).toBe(1);
    let injected = false;
    const raceDb = { ...fixture.db, async batch(statements: D1PreparedStatement[]) {
      if (!injected && statements.length > 2) {
        injected = true;
        fixture.raw.exec("UPDATE line_accounts SET is_active=CASE id WHEN 'acc-2' THEN 1 WHEN 'acc-3' THEN 0 ELSE is_active END");
      }
      return fixture.db.batch(statements);
    } } as D1Database;
    const beforeClaims = fixture.raw.prepare("SELECT * FROM broadcast_send_claims WHERE broadcast_id='b1' ORDER BY friend_id").all();
    const res = await createApp(raceDb).request('/api/broadcasts/b1/retry-failed', {
      method: 'POST', headers: CONFIRM_HEADERS,
      body: JSON.stringify({ expectedVersion: 2, scope: scopeBody.data.retryScopes.withoutStopped }),
    });
    expect(injected).toBe(true);
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ code: 'BULK_SCOPE_CHANGED' });
    expect(fixture.raw.prepare("SELECT send_attempt_no, lock_version FROM broadcasts WHERE id='b1'").get()).toEqual({ send_attempt_no: 1, lock_version: 2 });
    expect(fixture.raw.prepare("SELECT * FROM broadcast_send_claims WHERE broadcast_id='b1' ORDER BY friend_id").all()).toEqual(beforeClaims);
  });
});
