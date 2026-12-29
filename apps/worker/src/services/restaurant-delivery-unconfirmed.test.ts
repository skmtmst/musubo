/** 「送信中」と「確認できない」の線。一覧の印と運用状態の数が同じ線で数えることを実 SQLite で確かめる。 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTestD1, type SqliteD1 } from '../test-utils/d1-sqlite.js';
import { pendingResultsFor, resultUnknownOrderCount, UNKNOWN_AFTER_SECONDS } from './restaurant-delivery-unconfirmed.js';
import { deliveryIntegrationFailures } from './operations-health-delivery.js';

const TENANT = '00000000-0000-4000-8000-000000000001';
const NOW = 1_800_000_000;
let database: SqliteD1;

beforeEach(() => {
  database = createTestD1({ loginPolicy: 'off' });
  database.raw.prepare(`INSERT INTO line_accounts
    (id, channel_id, name, channel_access_token, channel_secret, is_active, tenant_id)
    VALUES ('account-1', 'ch-1', '店舗', 'token', 'secret', 1, ?)`).run(TENANT);
  database.raw.prepare(`INSERT INTO rt_organizations (id, account_id, tenant_id, name) VALUES ('org-1', 'account-1', ?, '統括')`).run(TENANT);
  database.raw.prepare(`INSERT INTO rt_stores (id, organization_id, name, code, area, capacity, status, line_account_id)
    VALUES ('store-1', 'org-1', '店舗', 'S1', '東京', 20, 'active', 'account-1')`).run();
});
afterEach(() => database.raw.close());

function order(id: string, service: string, status = 'new'): void {
  database.raw.prepare(`INSERT INTO rt_delivery_orders
    (id, account_id, store_id, service, external_order_id, order_number, status,
     total_amount, currency, item_count, received_at, version, created_at, updated_at)
    VALUES (?, 'account-1', 'store-1', ?, ?, ?, ?, 1000, 'JPY', 1, ?, 1, ?, ?)`)
    .run(id, service, `ext-${id}`, `#${id}`, status, NOW - 600, NOW - 600, NOW - 600);
}
function mark(orderId: string, service: string, errorCode: string | null, updatedAt: number, status = 'pending', id = `d-${orderId}`, action = 'accept'): void {
  database.raw.prepare(`INSERT INTO rt_delivery_dispatches
    (id, account_id, store_id, service, action, target_kind, target_id, status, error_code, attempts,
     requested_at, created_at, updated_at)
    VALUES (?, 'account-1', 'store-1', ?, ?, 'order', ?, ?, ?, 1, ?, ?, ?)`)
    .run(id, service, action, orderId, status, errorCode, updatedAt, updatedAt, updatedAt);
}
async function outcomes(ids: string[]) {
  const found = await pendingResultsFor(database.db, 'store-1', ids, NOW);
  return Object.fromEntries(ids.map((id) => [id, found.get(id)?.state ?? null]));
}

describe('送信中と確認できないの線', () => {
  it('出前館は送り始めてから 60 秒未満は送信中、60 秒からは途中で切れたものとして確認できない', async () => {
    expect(UNKNOWN_AFTER_SECONDS).toBe(60);
    order('o59', 'demaecan'); mark('o59', 'demaecan', 'delivery_send_started', NOW - 59);
    order('o60', 'demaecan'); mark('o60', 'demaecan', 'delivery_send_started', NOW - 60);
    order('ou', 'rocketnow'); mark('ou', 'rocketnow', 'delivery_result_unknown', NOW - 1);
    expect(await outcomes(['o59', 'o60', 'ou'])).toEqual({ o59: 'in_progress', o60: 'unknown', ou: 'unknown' });
    expect(await resultUnknownOrderCount(database.db, 'account-1', NOW)).toBe(2);
  });

  it('Uber は注文ごとの鍵が生きている間だけ送信中', async () => {
    order('live', 'ubereats'); mark('live', 'ubereats', 'delivery_result_unknown', NOW - 1);
    order('gone', 'ubereats'); mark('gone', 'ubereats', 'delivery_result_unknown', NOW - 1);
    database.raw.prepare(`INSERT INTO rt_resource_locks (resource_key, owner_token, expires_at, created_at) VALUES
      ('uber-webhook-order:ext-live', 'a', ?, ?), ('uber-webhook-order:ext-gone', 'b', ?, ?)`)
      .run(new Date((NOW + 30) * 1000).toISOString(), new Date(NOW * 1000).toISOString(),
        new Date((NOW - 1) * 1000).toISOString(), new Date((NOW - 61) * 1000).toISOString());
    expect(await outcomes(['live', 'gone'])).toEqual({ live: 'in_progress', gone: 'unknown' });
  });

  it('同じ注文に印が2つ残っていれば、確かめの記録が対象にするいちばん新しい印を返す', async () => {
    order('two', 'demaecan');
    mark('two', 'demaecan', 'delivery_result_unknown', NOW - 900, 'pending', 'old-mark', 'accept');
    mark('two', 'demaecan', 'delivery_result_unknown', NOW - 300, 'pending', 'new-mark', 'ready');
    const found = await pendingResultsFor(database.db, 'store-1', ['two'], NOW);
    expect(found.get('two')).toEqual({ id: 'new-mark', action: 'ready', state: 'unknown', since: new Date((NOW - 300) * 1000).toISOString() });
    // 運用状態は注文の数で数える（印の数ではない）。
    expect(await resultUnknownOrderCount(database.db, 'account-1', NOW)).toBe(1);
  });

  it('古い「確認できない」印が残っていても、最新の印が送信中なら、一覧も運用状態も送信中として扱う', async () => {
    order('mixed', 'demaecan');
    mark('mixed', 'demaecan', 'delivery_result_unknown', NOW - 900, 'pending', 'old', 'accept');
    mark('mixed', 'demaecan', 'delivery_send_started', NOW - 10, 'pending', 'live', 'ready');
    expect(await outcomes(['mixed'])).toEqual({ mixed: 'in_progress' });
    expect(await resultUnknownOrderCount(database.db, 'account-1', NOW)).toBe(0);
  });

  it('終わった注文・閉じた印・印の無い注文は出さず、運用状態では失敗の数と混ぜない', async () => {
    order('done', 'demaecan', 'canceled'); mark('done', 'demaecan', 'delivery_result_unknown', NOW - 600);
    order('failed', 'demaecan'); mark('failed', 'demaecan', 'delivery_rejected', NOW - 600, 'failed');
    order('plain', 'demaecan');
    order('open', 'demaecan', 'cooking'); mark('open', 'demaecan', 'delivery_result_unknown', NOW - 600);
    expect(await outcomes(['done', 'failed', 'plain', 'open'])).toEqual({ done: null, failed: null, plain: null, open: 'unknown' });
    const totals = await deliveryIntegrationFailures(database.db, 'account-1', new Date(NOW * 1000).toISOString());
    expect(totals.resultUnknownCount).toBe(1);
    // 失敗の数は、これまでどおり閉じた失敗の印だけから数える（確認できないは入れない）。
    expect(totals.failingCount).toBe(1);
  });
});
