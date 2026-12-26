import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import type { LineClient } from '@line-crm/line-sdk';
import type { Env } from '../../worker-env.js';
import type { AuthenticatedStaff } from '../../middleware/auth/principal/auth.js';
import { createTestD1, insertFriend, type SqliteD1 } from '../../test-utils/d1-sqlite.js';

vi.mock('../../services/stealth.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../services/stealth.js')>()),
  sleep: async () => {},
  calculateStaggerDelay: () => 0,
}));

import { broadcasts } from '../../routes/broadcasts.js';
import { computeDedupBroadcastPreview, processMultiAccountDedupBroadcast } from '../../services/dedup-broadcast.js';

const owner: AuthenticatedStaff = {
  id: 'owner-1',
  name: 'オーナー',
  role: 'owner',
  readOnly: false,
  tenantId: 'tenant-1',
};

const CONFIRM_HEADERS = {
  'Content-Type': 'application/json',
  'x-confirm-irreversible': 'broadcast-send',
};

function createApp(db: D1Database) {
  const instance = new Hono<Env>();
  instance.use('*', async (c, next) => {
    c.env = {
      DB: db,
      LINE_CHANNEL_ACCESS_TOKEN: 'default-token',
      WORKER_URL: 'https://worker.example',
    } as Env['Bindings'];
    c.set('staff', owner);
    await next();
  });
  instance.route('/', broadcasts);
  return instance;
}

function makeLineClient() {
  const calls: string[][] = [];
  const client = {
    async multicast(userIds: string[]) {
      calls.push([...userIds]);
      return { requestId: 'req-dedup' };
    },
    async pushMessage(userId: string) {
      calls.push([userId]);
    },
    async pushMessageWithRequestId(userId: string) {
      calls.push([userId]);
      return { requestId: 'req-dedup' };
    },
  } as unknown as LineClient;
  return { client, sentUserIds: () => calls.flat() };
}

describe('複数アカウント重複除外配信の停止分を含めない再送', () => {
  let fixture: SqliteD1;

  beforeEach(() => {
    fixture = createTestD1();
    fixture.raw.exec(`
      INSERT INTO tenants (id, name) VALUES ('tenant-1', '統括1');
      INSERT INTO line_accounts (id, channel_id, name, channel_access_token, channel_secret, is_active, tenant_id)
      VALUES
        ('acc-1', 'ch-1', '店舗1', 'tok-1', 'sec-1', 1, 'tenant-1'),
        ('acc-2', 'ch-2', '店舗2', 'tok-2', 'sec-2', 1, 'tenant-1');
    `);
    insertFriend(fixture.raw, 'f1', { line_account_id: 'acc-1' });
    insertFriend(fixture.raw, 'f2', { line_account_id: 'acc-1' });
    insertFriend(fixture.raw, 'f3', { line_account_id: 'acc-1' });
    insertFriend(fixture.raw, 'f4', { line_account_id: 'acc-2' });
    insertFriend(fixture.raw, 'f5', { line_account_id: 'acc-2' });
  });

  afterEach(() => {
    fixture.raw.close();
  });

  async function runDedupFromDb(broadcastId: string) {
    const row = fixture.raw.prepare(`
      SELECT id, account_ids, dedup_priority, message_type, message_content,
             dedup_progress, send_attempt_no, lock_version
        FROM broadcasts WHERE id = ?
    `).get(broadcastId) as {
      id: string;
      account_ids: string | null;
      dedup_priority: string | null;
      message_type: string;
      message_content: string;
      dedup_progress: string | null;
      send_attempt_no: number;
      lock_version: number;
    };
    const line = makeLineClient();
    const result = await processMultiAccountDedupBroadcast(fixture.db, row, () => line.client);
    return { result, sentUserIds: line.sentUserIds() };
  }

  it('同一アカウントの束に停止前未送信が混在していても束ごと止まらず、混み合い失敗だけに送る', async () => {
    const audience = await computeDedupBroadcastPreview(fixture.db, ['acc-1'], ['acc-1']);
    const f1Recipient = audience.perAccount[0]!.recipients.find((r) => r.friendId === 'f1')!;
    const progressJson = JSON.stringify({
      sentIdentKeys: [f1Recipient.identKey],
      audience,
    });

    fixture.raw.prepare(`
      INSERT INTO broadcasts
        (id, title, message_type, message_content, target_type, account_ids, dedup_priority,
         status, batch_offset, track_links, dedup_progress, stopped_at, send_attempt_no, lock_version, created_at)
      VALUES
        ('b-same-batch', '合同配信', 'text', 'お知らせ', 'multi-account-dedup', '["acc-1"]', '["acc-1"]',
         'sending', 0, 0, ?, '2026-10-01T10:00:00.000+09:00', 1, 2, '2026-10-01T09:00:00.000+09:00')
    `).run(progressJson);

    fixture.raw.prepare(`
      INSERT INTO broadcast_send_claims
        (broadcast_id, friend_id, line_account_id, attempt_no, state, dispatched_at, settled_at, error_code, created_at, updated_at)
      VALUES
        ('b-same-batch', 'f1', 'acc-1', 1, 'sent', '2026-10-01T09:10:00.000+09:00', '2026-10-01T09:10:01.000+09:00', NULL, '2026-10-01T09:10:00.000+09:00', '2026-10-01T09:10:01.000+09:00'),
        ('b-same-batch', 'f2', 'acc-1', 1, 'failed', '2026-10-01T09:10:00.000+09:00', '2026-10-01T09:10:01.000+09:00', 'line_http_429', '2026-10-01T09:10:00.000+09:00', '2026-10-01T09:10:01.000+09:00'),
        ('b-same-batch', 'f3', 'acc-1', 1, 'failed', NULL, '2026-10-01T10:00:00.000+09:00', 'stopped_before_dispatch', '2026-10-01T09:10:00.000+09:00', '2026-10-01T10:00:00.000+09:00')
    `).run();

    const app = createApp(fixture.db);
    const detailPollRes = await app.request('/api/broadcasts/b-same-batch');
    expect(detailPollRes.status).toBe(200);
    const detailPollBody = await detailPollRes.json() as { data: { ledger: Record<string, unknown> } };
    expect(detailPollBody.data.ledger.retryScopes).toBeUndefined();
    expect(detailPollBody.data.ledger.retryBreakdown).toBeUndefined();

    const scopeRes = await app.request('/api/broadcasts/b-same-batch/retry-scope');
    expect(scopeRes.status).toBe(200);
    const scopeBody = await scopeRes.json() as {
      data: {
        retryScopes: { withoutStopped: unknown };
        retryBreakdown: Record<string, number>;
        inactiveAccountCount: number;
      };
    };
    expect(scopeBody.data.inactiveAccountCount).toBe(0);
    expect(scopeBody.data.retryBreakdown).toEqual({
      rateLimited: 1,
      stopped: 1,
      interpolation: 0,
      coupon: 0,
      unsent: 0,
    });

    const retryRes = await app.request('/api/broadcasts/b-same-batch/retry-failed', {
      method: 'POST',
      headers: CONFIRM_HEADERS,
      body: JSON.stringify({
        expectedVersion: 2,
        scope: scopeBody.data.retryScopes.withoutStopped,
      }),
    });
    expect(retryRes.status).toBe(202);

    const { result, sentUserIds } = await runDedupFromDb('b-same-batch');
    expect(sentUserIds).toEqual(['Uf2']);
    expect(result.complete).toBe(true);
    expect(result.stopped).toBe(false);
  });

  it('停止前に未到達で台帳に行が無い別アカウントの宛先にも、停止分を含めない再送では送らず、後で含める再送では送れる', async () => {
    const audience = await computeDedupBroadcastPreview(fixture.db, ['acc-1', 'acc-2'], ['acc-1', 'acc-2']);
    const f1Recipient = audience.perAccount[0]!.recipients.find((r) => r.friendId === 'f1')!;
    const f3Recipient = audience.perAccount[0]!.recipients.find((r) => r.friendId === 'f3')!;
    const progressJson = JSON.stringify({
      sentIdentKeys: [f1Recipient.identKey, f3Recipient.identKey],
      audience,
    });

    fixture.raw.prepare(`
      INSERT INTO broadcasts
        (id, title, message_type, message_content, target_type, account_ids, dedup_priority,
         status, batch_offset, track_links, dedup_progress, stopped_at, send_attempt_no, lock_version, created_at)
      VALUES
        ('b-unreached', '合同配信2', 'text', 'お知らせ', 'multi-account-dedup', '["acc-1","acc-2"]', '["acc-1","acc-2"]',
         'sending', 0, 0, ?, '2026-10-01T10:00:00.000+09:00', 1, 2, '2026-10-01T09:00:00.000+09:00')
    `).run(progressJson);

    // acc-1 は f1, f3 が送信済み、f2 が 429 失敗。acc-2 の f4, f5 は停止前に未到達のため台帳に行が無い。
    fixture.raw.prepare(`
      INSERT INTO broadcast_send_claims
        (broadcast_id, friend_id, line_account_id, attempt_no, state, dispatched_at, settled_at, error_code, created_at, updated_at)
      VALUES
        ('b-unreached', 'f1', 'acc-1', 1, 'sent', '2026-10-01T09:10:00.000+09:00', '2026-10-01T09:10:01.000+09:00', NULL, '2026-10-01T09:10:00.000+09:00', '2026-10-01T09:10:01.000+09:00'),
        ('b-unreached', 'f3', 'acc-1', 1, 'sent', '2026-10-01T09:10:00.000+09:00', '2026-10-01T09:10:01.000+09:00', NULL, '2026-10-01T09:10:00.000+09:00', '2026-10-01T09:10:01.000+09:00'),
        ('b-unreached', 'f2', 'acc-1', 1, 'failed', '2026-10-01T09:10:00.000+09:00', '2026-10-01T09:10:01.000+09:00', 'line_http_429', '2026-10-01T09:10:00.000+09:00', '2026-10-01T09:10:01.000+09:00')
    `).run();

    const app = createApp(fixture.db);
    const scopeRes = await app.request('/api/broadcasts/b-unreached/retry-scope');
    expect(scopeRes.status).toBe(200);
    const scopeBody = await scopeRes.json() as {
      data: {
        retryableCount: number;
        inactiveAccountCount: number;
        retryBreakdown: Record<string, number>;
        retryScopes: { all: { expectedCount: number }; withoutStopped: { expectedCount: number } };
      };
    };
    expect(scopeBody.data.retryBreakdown).toEqual({
      rateLimited: 1,
      stopped: 2,
      interpolation: 0,
      coupon: 0,
      unsent: 0,
    });
    expect(scopeBody.data.retryableCount).toBe(3);
    expect(scopeBody.data.inactiveAccountCount).toBe(0);
    expect(scopeBody.data.retryScopes.all.expectedCount).toBe(3);
    expect(scopeBody.data.retryScopes.withoutStopped.expectedCount).toBe(1);

    const retryWithoutStopped = await app.request('/api/broadcasts/b-unreached/retry-failed', {
      method: 'POST',
      headers: CONFIRM_HEADERS,
      body: JSON.stringify({
        expectedVersion: 2,
        scope: scopeBody.data.retryScopes.withoutStopped,
      }),
    });
    expect(retryWithoutStopped.status).toBe(202);
    expect(await retryWithoutStopped.json()).toMatchObject({ retryTargets: 1, attemptNo: 2, skippedInactiveCount: 0 });

    const firstRun = await runDedupFromDb('b-unreached');
    expect(firstRun.sentUserIds).toEqual(['Uf2']);
    expect(firstRun.result.complete).toBe(true);
    expect(firstRun.result.stopped).toBe(false);

    // 完了状態へ進んだあと、停止分を含める再送を選べば f4, f5 だけに1通ずつ送られ、既送の f1, f2, f3 には二度送らない。
    fixture.raw.prepare(`UPDATE broadcasts SET status = 'sent' WHERE id = 'b-unreached'`).run();
    const afterFirstScope = await (await app.request('/api/broadcasts/b-unreached/retry-scope')).json() as {
      data: { version: number; retryScopes: { all: { expectedCount: number } } };
    };
    expect(afterFirstScope.data.retryScopes.all.expectedCount).toBe(2);

    const retryWithStopped = await app.request('/api/broadcasts/b-unreached/retry-failed', {
      method: 'POST',
      headers: CONFIRM_HEADERS,
      body: JSON.stringify({
        expectedVersion: afterFirstScope.data.version,
        scope: afterFirstScope.data.retryScopes.all,
      }),
    });
    expect(retryWithStopped.status).toBe(202);
    expect(await retryWithStopped.json()).toMatchObject({ retryTargets: 2, attemptNo: 3 });

    const secondRun = await runDedupFromDb('b-unreached');
    expect(secondRun.sentUserIds.sort()).toEqual(['Uf4', 'Uf5']);
    expect(secondRun.result.complete).toBe(true);
  });

  async function seedTwoAccountDedup(id: string, status: string, stoppedAt: string | null) {
    const audience = await computeDedupBroadcastPreview(fixture.db, ['acc-1', 'acc-2'], ['acc-1', 'acc-2']);
    const identOf = (friendId: string) =>
      audience.perAccount.flatMap((a) => a.recipients).find((r) => r.friendId === friendId)!.identKey;
    fixture.raw.prepare(`
      INSERT INTO broadcasts
        (id, title, message_type, message_content, target_type, account_ids, dedup_priority,
         status, batch_offset, track_links, dedup_progress, stopped_at, send_attempt_no, lock_version, created_at)
      VALUES (?, '合同', 'text', 'お知らせ', 'multi-account-dedup', '["acc-1","acc-2"]', '["acc-1","acc-2"]',
         ?, 0, 0, ?, ?, 1, 2, '2026-10-01T09:00:00.000+09:00')
    `).run(id, status, JSON.stringify({ sentIdentKeys: [identOf('f1'), identOf('f3')], audience }), stoppedAt);
    fixture.raw.prepare(`
      INSERT INTO broadcast_send_claims
        (broadcast_id, friend_id, line_account_id, attempt_no, state, dispatched_at, settled_at, error_code, created_at, updated_at)
      VALUES
        (?, 'f1', 'acc-1', 1, 'sent', 'x', 'x', NULL, 'x', 'x'),
        (?, 'f3', 'acc-1', 1, 'sent', 'x', 'x', NULL, 'x', 'x'),
        (?, 'f2', 'acc-1', 1, 'failed', 'x', 'x', 'line_http_429', 'x', 'x')
    `).run(id, id, id);
  }

  it('停止中かつ店舗2が稼働停止中に再送し送信前に店舗2を有効化しても f2 だけに送り、店舗2の有効化後に改めて選べる', async () => {
    await seedTwoAccountDedup('b-inactive-stopped', 'sending', '2026-10-01T10:00:00.000+09:00');
    fixture.raw.exec(`UPDATE line_accounts SET is_active = 0 WHERE id = 'acc-2'`);

    const app = createApp(fixture.db);
    const scopeBody = await (await app.request('/api/broadcasts/b-inactive-stopped/retry-scope')).json() as {
      data: {
        version: number;
        retryableCount: number;
        inactiveAccountCount: number;
        retryScopes: {
          withoutStopped: { expectedCount: number; includeStopped: boolean; before: string; token: string };
          all: { expectedCount: number; includeStopped: boolean; before: string; token: string };
        };
      };
    };
    expect(scopeBody.data.retryableCount).toBe(1);
    expect(scopeBody.data.inactiveAccountCount).toBe(2);
    expect(scopeBody.data.retryScopes.withoutStopped.expectedCount).toBe(1);
    expect(scopeBody.data.retryScopes.all.expectedCount).toBe(1);

    const retryRes = await app.request('/api/broadcasts/b-inactive-stopped/retry-failed', {
      method: 'POST',
      headers: CONFIRM_HEADERS,
      body: JSON.stringify({
        expectedVersion: 2,
        scope: scopeBody.data.retryScopes.withoutStopped,
      }),
    });
    expect(retryRes.status).toBe(202);
    expect(await retryRes.json()).toMatchObject({
      retryTargets: 1,
      attemptNo: 2,
      skippedInactiveCount: 2,
    });

    // 送信処理が走る前に店舗2を有効化しても、今回の試行では f2 だけに送る
    fixture.raw.exec(`UPDATE line_accounts SET is_active = 1 WHERE id = 'acc-2'`);
    const firstRun = await runDedupFromDb('b-inactive-stopped');
    expect(firstRun.sentUserIds).toEqual(['Uf2']);
    expect(firstRun.result.complete).toBe(true);

    // 完了後に改めて範囲を開けば、有効化された店舗2の f4, f5 を選んで送ることができ、既送分には二重送信しない
    fixture.raw.prepare(`UPDATE broadcasts SET status = 'sent' WHERE id = 'b-inactive-stopped'`).run();
    const secondScope = await (await app.request('/api/broadcasts/b-inactive-stopped/retry-scope')).json() as {
      data: {
        version: number;
        inactiveAccountCount: number;
        retryScopes: { all: { expectedCount: number; includeStopped: boolean; before: string; token: string } };
      };
    };
    expect(secondScope.data.inactiveAccountCount).toBe(0);
    expect(secondScope.data.retryScopes.all.expectedCount).toBe(2);

    const secondRetry = await app.request('/api/broadcasts/b-inactive-stopped/retry-failed', {
      method: 'POST',
      headers: CONFIRM_HEADERS,
      body: JSON.stringify({
        expectedVersion: secondScope.data.version,
        scope: secondScope.data.retryScopes.all,
      }),
    });
    expect(secondRetry.status).toBe(202);
    expect(await secondRetry.json()).toMatchObject({ retryTargets: 2, attemptNo: 3, skippedInactiveCount: 0 });

    const secondRun = await runDedupFromDb('b-inactive-stopped');
    expect(secondRun.sentUserIds.sort()).toEqual(['Uf4', 'Uf5']);
  });

  it('送信完了後に台帳未登録の別店舗宛先が残っている配信でも、停止分を含めない再送では混み合い失敗の f2 だけに送る', async () => {
    await seedTwoAccountDedup('b-sent-unclaimed', 'sent', null);
    const app = createApp(fixture.db);
    const scopeBody = await (await app.request('/api/broadcasts/b-sent-unclaimed/retry-scope')).json() as {
      data: {
        version: number;
        retryBreakdown: Record<string, number>;
        retryScopes: {
          withoutStopped: { expectedCount: number; includeStopped: boolean; before: string; token: string };
          all: { expectedCount: number; includeStopped: boolean; before: string; token: string };
        };
      };
    };
    expect(scopeBody.data.retryBreakdown).toEqual({
      rateLimited: 1,
      stopped: 2,
      interpolation: 0,
      coupon: 0,
      unsent: 0,
    });
    expect(scopeBody.data.retryScopes.withoutStopped.expectedCount).toBe(1);
    expect(scopeBody.data.retryScopes.all.expectedCount).toBe(3);

    const retryRes = await app.request('/api/broadcasts/b-sent-unclaimed/retry-failed', {
      method: 'POST',
      headers: CONFIRM_HEADERS,
      body: JSON.stringify({
        expectedVersion: 2,
        scope: scopeBody.data.retryScopes.withoutStopped,
      }),
    });
    expect(retryRes.status).toBe(202);
    const run = await runDedupFromDb('b-sent-unclaimed');
    expect(run.sentUserIds).toEqual(['Uf2']);
  });

  it('範囲指定なしの従来要求や台帳行の欠落があっても、2回目以降の試行では押さえた宛先だけに送り停止店舗へは送らない', async () => {
    await seedTwoAccountDedup('b-legacy-unscoped', 'sent', null);
    fixture.raw.exec(`UPDATE line_accounts SET is_active = 0 WHERE id = 'acc-2'`);

    const app = createApp(fixture.db);
    const retryRes = await app.request('/api/broadcasts/b-legacy-unscoped/retry-failed', {
      method: 'POST',
      headers: CONFIRM_HEADERS,
      body: JSON.stringify({ expectedVersion: 2 }),
    });
    expect(retryRes.status).toBe(202);
    expect(await retryRes.json()).toMatchObject({
      retryTargets: 1,
      attemptNo: 2,
      skippedInactiveCount: 2,
    });

    // 仮に台帳から停止店舗の行が無く送信前に店舗2が有効化されても、2回目以降の送信側は押さえた行だけに送る
    fixture.raw.exec(`DELETE FROM broadcast_send_claims WHERE broadcast_id = 'b-legacy-unscoped' AND friend_id = 'f5'`);
    fixture.raw.exec(`UPDATE line_accounts SET is_active = 1 WHERE id = 'acc-2'`);

    const run = await runDedupFromDb('b-legacy-unscoped');
    expect(run.sentUserIds).toEqual(['Uf2']);
  });

  it('照合とbatch実行のあいだに未到達宛先が送達不明として記録された場合、最終件数照合でbatch全体を巻き戻して409を返す', async () => {
    await seedTwoAccountDedup('b-final-count-guard', 'sending', '2026-10-01T10:00:00.000+09:00');
    const app = createApp(fixture.db);
    const scopeBody = await (await app.request('/api/broadcasts/b-final-count-guard/retry-scope')).json() as {
      data: { retryScopes: { all: { expectedCount: number; includeStopped: boolean; before: string; token: string } } };
    };
    expect(scopeBody.data.retryScopes.all.expectedCount).toBe(3);

    let injected = false;
    const raceDb = {
      ...fixture.db,
      async batch(statements: D1PreparedStatement[]) {
        if (!injected && statements.length >= 4) {
          injected = true;
          fixture.raw.prepare(`
            INSERT INTO broadcast_send_claims
              (broadcast_id, friend_id, line_account_id, attempt_no, state, dispatched_at, settled_at, error_code, created_at, updated_at)
            VALUES ('b-final-count-guard', 'f4', 'acc-2', 1, 'unknown', 'x', 'x', 'stopped_mid_dispatch', 'x', 'x')
          `).run();
        }
        return fixture.db.batch(statements);
      },
    } as D1Database;

    const retryRes = await createApp(raceDb).request('/api/broadcasts/b-final-count-guard/retry-failed', {
      method: 'POST',
      headers: CONFIRM_HEADERS,
      body: JSON.stringify({
        expectedVersion: 2,
        scope: scopeBody.data.retryScopes.all,
      }),
    });
    expect(retryRes.status).toBe(409);
    expect(await retryRes.json()).toMatchObject({
      code: 'BULK_SCOPE_CHANGED',
      data: { currentCount: 2 },
    });
    const row = fixture.raw.prepare(`SELECT send_attempt_no, lock_version FROM broadcasts WHERE id = 'b-final-count-guard'`).get();
    expect(row).toEqual({ send_attempt_no: 1, lock_version: 2 });
  });
});
