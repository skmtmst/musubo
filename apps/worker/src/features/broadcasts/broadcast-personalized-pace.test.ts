/*
 * 差し込み配信は multicast が使えず、1人ずつ push する。
 * Workers の subrequest 上限1,000を守りながら、途中で切れても次の cron が保存済みの位置から再開できることを確かめる。
 */
import { describe, expect, it } from 'vitest';
import { createTestD1, insertFriend } from '../../test-utils/d1-sqlite.js';
import { processQueuedBroadcasts } from './broadcast.js';
import { CouponDeliveryBlockedError } from '../../services/coupon-delivery-guard.js';

/** 送った相手を数えるだけの LineClient。 */
function makeLineClient() {
  const pushed: string[] = [];
  const client = {
    async pushMessage(userId: string) {
      pushed.push(userId);
    },
    async pushMessageWithRequestId(userId: string) {
      pushed.push(userId);
      return { requestId: 'req-1' };
    },
  } as unknown as import('@line-crm/line-sdk').LineClient;
  return { client, pushed };
}

function queuePersonalizedBroadcast(
  raw: import('better-sqlite3').Database,
  id: string,
  friendCount: number,
): void {
  for (let i = 0; i < friendCount; i++) {
    insertFriend(raw, `f${String(i).padStart(4, '0')}`);
  }
  raw
    .prepare(
      `INSERT INTO broadcasts
         (id, title, message_type, message_content, target_type, segment_conditions, status, batch_offset, track_links, created_at)
       VALUES (?, ?, 'text', ?, 'all', ?, 'sending', 0, 0, ?)`,
    )
    .run(
      id,
      '差し込みのある配信',
      '{{name}} さんへ',
      // cron が拾うのは segment_conditions か account_ids が入っているもの。
      JSON.stringify([{ type: 'is_following', value: true }]),
      '2026-01-01T00:00:00.000',
    );
}

describe('1人ずつ送る配信の進み方', () => {
  it('1回のcronで150人まで進む', async () => {
    const { db, raw } = createTestD1();
    queuePersonalizedBroadcast(raw, 'b1', 400);
    const { client, pushed } = makeLineClient();

    await processQueuedBroadcasts(db, client);

    // 10人ずつ返していた頃はここが 10 だった。cron は5分刻みなので、
    // 400人送り終えるのに 200 分かかっていた計算になる。
    expect(pushed).toHaveLength(150);
    const row = raw.prepare('SELECT batch_offset, status FROM broadcasts WHERE id = ?').get('b1') as {
      batch_offset: number;
      status: string;
    };
    expect(row.batch_offset).toBe(150);
    expect(row.status).toBe('sending');
  });

  it('次のcronは続きから送り、同じ人に二度送らない', async () => {
    const { db, raw } = createTestD1();
    queuePersonalizedBroadcast(raw, 'b1', 400);

    const first = makeLineClient();
    await processQueuedBroadcasts(db, first.client);
    const second = makeLineClient();
    await processQueuedBroadcasts(db, second.client);
    const third = makeLineClient();
    await processQueuedBroadcasts(db, third.client);

    const all = [...first.pushed, ...second.pushed, ...third.pushed];
    expect(all).toHaveLength(400);
    expect(new Set(all).size).toBe(400);
  });

  it('未公開クーポンだけの宛先を見送り、次の宛先への差し込み配信を続ける', async () => {
    const { db, raw } = createTestD1();
    queuePersonalizedBroadcast(raw, 'coupon-blocked', 2);
    const { client, pushed } = makeLineClient();
    const original = client.pushMessageWithRequestId.bind(client);
    let first = true;
    client.pushMessageWithRequestId = async (...args) => {
      if (first) { first = false; throw new CouponDeliveryBlockedError(); }
      return original(...args);
    };
    await processQueuedBroadcasts(db, client);
    expect(pushed).toHaveLength(1);
    expect(raw.prepare("SELECT status,success_count FROM broadcasts WHERE id='coupon-blocked'").get()).toEqual({ status: 'sent', success_count: 1 });
    expect(raw.prepare("SELECT state,error_code FROM broadcast_send_claims WHERE broadcast_id='coupon-blocked' ORDER BY friend_id").all()).toEqual([
      { state: 'failed', error_code: 'coupon_not_deliverable' }, { state: 'sent', error_code: null },
    ]);
    raw.close();
  });

  it('人数が上限より少なければ、その回で送り終える', async () => {
    const { db, raw } = createTestD1();
    queuePersonalizedBroadcast(raw, 'b1', 30);
    const { client, pushed } = makeLineClient();

    await processQueuedBroadcasts(db, client);

    expect(pushed).toHaveLength(30);
    const row = raw.prepare('SELECT status, success_count FROM broadcasts WHERE id = ?').get('b1') as { status: string; success_count: number };
    expect(row).toEqual({ status: 'sent', success_count: 30 });
  });

  it('1人送るたびに全件を数え直さず、tickの終わりと完了時だけ数え直す（1万件で67回）', async () => {
    const { db, raw } = createTestD1();
    const total = 10_000;
    const insertMany = raw.transaction(() => {
      const stmt = raw.prepare(
        `INSERT INTO friends (id, line_user_id, display_name, is_following) VALUES (?, ?, ?, 1)`,
      );
      for (let i = 0; i < total; i++) {
        const id = `f${String(i).padStart(5, '0')}`;
        stmt.run(id, `U${id}`, `友だち${i}`);
      }
      raw.prepare(
        `INSERT INTO broadcasts
           (id, title, message_type, message_content, target_type, segment_conditions, status, batch_offset, track_links, created_at)
         VALUES ('b-10k', '1万件の差し込み配信', 'text', '{{name}} さんへ', 'all', ?, 'sending', 0, 0, '2026-01-01T00:00:00.000')`,
      ).run(JSON.stringify([{ type: 'is_following', value: true }]));
    });
    insertMany();

    let fullRecounts = 0;
    let deltaUpdates = 0;
    const countedDb = {
      ...db,
      prepare(sql: string) {
        if (/SELECT\s+COUNT\(\*\)\s+FROM\s+broadcast_send_claims\s+WHERE\s+broadcast_id\s*=\s*\?\s+AND\s+state\s*=\s*'sent'/i.test(sql)) {
          fullRecounts += 1;
        }
        if (/success_count\s*=\s*success_count\s*\+\s*changes\(\)/i.test(sql)) deltaUpdates += 1;
        return db.prepare(sql);
      },
    } as D1Database;

    const { client, pushed } = makeLineClient();
    let ticks = 0;
    while (ticks < 100) {
      ticks += 1;
      await processQueuedBroadcasts(countedDb, client);
      const state = raw.prepare('SELECT status, success_count FROM broadcasts WHERE id = ?').get('b-10k') as {
        status: string;
        success_count: number;
      };
      expect(state.success_count).toBe(pushed.length);
      if (state.status === 'sent') break;
    }

    expect(pushed).toHaveLength(total);
    // 150人/tick で 66回の途中解放 + 67回目（残り100人）の完了時 = 合計 67回（1人ごとなら10,000回超）。
    expect(ticks).toBe(Math.ceil(total / 150));
    expect(fullRecounts).toBe(67);
    expect(deltaUpdates).toBe(total);
  }, 60_000);
});
