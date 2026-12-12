import Database from 'better-sqlite3';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import {
  acceptEventWaitlistOffer,
  createEventWaitlistOfferSender,
  enqueueEventWaitlistPromotion,
  getEventOccurrenceApplicants,
  getEventWaitlistOffer,
  getMyEventWaitlist,
  cancelMyEventWaitlist,
  processEventWaitlistPromotionJobs,
  promoteEventWaitlist,
  reorderEventWaitlist,
} from './event-waitlist.js';
import type { EventWaitlistOfferSender } from './event-waitlist-sender.js';

function asD1(sqlite: Database.Database, beforeRun?: (query: string) => Promise<void>): D1Database {
  function prepare(query: string): D1PreparedStatement {
    const statement = sqlite.prepare(query);
    const make = (params: unknown[]): D1PreparedStatement => ({
      bind: (...next: unknown[]) => make(next),
      async all<T>() {
        return { results: statement.all(...params) as T[], success: true, meta: {} };
      },
      async first<T>() {
        return (statement.get(...params) as T | undefined) ?? null;
      },
      async run<T>() {
        if (beforeRun) await beforeRun(query);
        const info = statement.run(...params);
        return { success: true, meta: { changes: info.changes }, results: [] } as T;
      },
      raw: async () => [],
    } as unknown as D1PreparedStatement);
    return make([]);
  }
  return {
    prepare,
    async batch(statements: D1PreparedStatement[]) {
      const results = [];
      for (const statement of statements) results.push(await statement.run());
      return results;
    },
  } as unknown as D1Database;
}

describe('event waitlist and applicants', () => {
  let sqlite: Database.Database;
  let db: D1Database;

  beforeEach(() => {
    sqlite = new Database(':memory:');
    sqlite.exec(readFileSync(join(import.meta.dirname, '../../../../packages/db/bootstrap.sql'), 'utf8'));
    sqlite.pragma('foreign_keys = ON');
    sqlite.exec(`
      INSERT INTO line_accounts (id, channel_id, name, channel_access_token, channel_secret)
      VALUES ('account-a', 'channel-a', 'A店', 'token-a', 'secret-a'),
             ('account-b', 'channel-b', 'B店', 'token-b', 'secret-b');
      INSERT INTO friends (id, line_user_id, display_name, picture_url, line_account_id)
      VALUES ('friend-a', 'Ua', '田中さん', 'https://example.test/a.png', 'account-a'),
             ('friend-b', 'Ub', '鈴木さん', NULL, 'account-a'),
             ('friend-c', 'Uc', '佐藤さん', NULL, 'account-a');
      INSERT INTO events (id, line_account_id, name, venue_name, venue_url, target_type)
      VALUES ('event-a', 'account-a', 'しつけ教室', '教室A', 'https://example.test/map', 'single');
      INSERT INTO event_slots (id, event_id, starts_at, ends_at, capacity)
      VALUES ('slot-a', 'event-a', '2099-06-01T01:00:00.000Z', '2099-06-01T03:00:00.000Z', 3),
             ('slot-empty', 'event-a', '2099-06-02T01:00:00.000Z', '2099-06-02T03:00:00.000Z', 3),
             ('slot-past', 'event-a', '2020-06-01T01:00:00.000Z', '2020-06-01T03:00:00.000Z', 3);
    `);
    db = asD1(sqlite);
  });

  afterEach(() => sqlite.close());

  function seedBooking(): void {
    sqlite.exec(`
      INSERT INTO event_bookings (
        id, line_account_id, event_id, slot_id, friend_id, status, requested_at,
        identity_key, party_size, answer_snapshot_json, first_participation,
        first_participation_attended_count, first_participation_checked_at
      ) VALUES (
        'booking-a', 'account-a', 'event-a', 'slot-a', 'friend-a', 'confirmed',
        '2026-09-01T00:00:00.000Z', 'friend-a', 2,
        '{"companion":"母","pet":"ポチ"}', 1, 0, '2026-09-01T00:00:00.000Z'
      );
    `);
  }

  function seedWaitlist(): void {
    sqlite.exec(`
      INSERT INTO event_waitlist (
        id, line_account_id, event_id, slot_id, friend_id, identity_key, status,
        party_size, answer_snapshot_json, first_participation,
        first_participation_attended_count, first_participation_checked_at,
        created_at, updated_at
      ) VALUES (
        'wait-a', 'account-a', 'event-a', 'slot-a', 'friend-b', 'friend-b', 'waiting',
        1, '{"pet":"ミミ"}', 0, 2, '2026-09-01T01:00:00.000Z',
        '2026-09-01T01:00:00.000Z', '2026-09-01T01:00:00.000Z'
      );
    `);
  }

  async function seedOffered(token: string, expiresAt = '2099-06-02T00:00:00.000Z'): Promise<void> {
    seedWaitlist();
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token));
    const hash = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
    sqlite.prepare(
      `UPDATE event_waitlist
          SET status = 'offered', offered_at = '2099-05-31T00:00:00.000Z',
              offer_expires_at = ?, offer_token_hash = ?, notified_at = '2099-05-31T00:00:00.000Z'
        WHERE id = 'wait-a'`,
    ).run(expiresAt, hash);
  }

  test('normal: 申込時点の人数・回答・初回判定を同じアカウントへ返す', async () => {
    seedBooking();
    seedWaitlist();
    const data = await getEventOccurrenceApplicants(db, {
      occurrenceId: 'slot-a', lineAccountId: 'account-a',
    });
    expect(data).toMatchObject({
      occurrence: { id: 'slot-a', eventId: 'event-a', capacity: 3, activeSeats: 2, version: 1 },
      summary: { bookingCount: 1, waitingCount: 1, activeSeats: 2 },
      applicants: [
        {
          source: 'booking', friendId: 'friend-a', partySize: 2,
          answers: { companion: '母', pet: 'ポチ' },
          firstParticipation: { isFirst: true, attendedCount: 0 },
        },
        {
          source: 'waitlist', friendId: 'friend-b', partySize: 1,
          answers: { pet: 'ミミ' },
          firstParticipation: { isFirst: false, attendedCount: 2 },
        },
      ],
    });
  });

  test('案内中の待機者だけに、案内期限を開催回の申込者応答へ返す', async () => {
    await seedOffered('offer-expiry-view-token-123456789012345678901234567890', '2099-06-02T00:00:00.000Z');

    const data = await getEventOccurrenceApplicants(db, {
      occurrenceId: 'slot-a', lineAccountId: 'account-a',
    });

    expect(data?.applicants).toEqual([
      expect.objectContaining({
        source: 'waitlist', id: 'wait-a', status: 'offered',
        offeredAt: '2099-05-31T00:00:00.000Z',
        offerExpiresAt: '2099-06-02T00:00:00.000Z',
      }),
    ]);
  });

  test('取消・却下・期限切れを表示/CSV/配信の元になる申込者snapshotへ混ぜない', async () => {
    seedBooking();
    seedWaitlist();
    sqlite.exec(`
      INSERT INTO event_bookings (id, line_account_id, event_id, slot_id, friend_id, status, requested_at, identity_key)
      VALUES ('booking-cancelled', 'account-a', 'event-a', 'slot-a', 'friend-c', 'cancelled', '2026-09-02T00:00:00.000Z', 'cancelled');
      UPDATE event_bookings SET status = 'rejected' WHERE id = 'booking-a';
      UPDATE event_waitlist SET status = 'converted' WHERE id = 'wait-a';
    `);
    const data = await getEventOccurrenceApplicants(db, { occurrenceId: 'slot-a', lineAccountId: 'account-a' });
    expect(data?.applicants).toEqual([]);
    expect(data?.summary).toMatchObject({ bookingCount: 0, waitingCount: 0 });
  });

  test('IDEA-29: 席数別の集計・終了した待ち履歴・当日受付を人数で返す', async () => {
    // 確定2人・承認待ち1人・待機1人・案内中2人・繰上げ済み1人・期限切れ1人・参加済1人。
    seedBooking(); // booking-a は確定済みで2人分。
    seedWaitlist(); // wait-a は待機中で1人分。
    sqlite.exec(`
      INSERT INTO event_bookings (
        id, line_account_id, event_id, slot_id, friend_id, status, requested_at,
        identity_key, party_size, updated_at
      ) VALUES
        ('booking-req', 'account-a', 'event-a', 'slot-a', 'friend-c', 'requested',
         '2026-09-01T02:00:00.000Z', 'friend-c-req', 1, '2026-09-01T02:00:00.000Z'),
        ('booking-att', 'account-a', 'event-a', 'slot-a', 'friend-c', 'attended',
         '2026-09-01T03:00:00.000Z', 'friend-c-att', 1, '2099-06-01T05:00:00.000Z'),
        ('event-waitlist:wait-done', 'account-a', 'event-a', 'slot-a', 'friend-c', 'confirmed',
         '2026-08-31T00:00:00.000Z', 'friend-c-done', 1, '2026-08-31T00:00:00.000Z');
      INSERT INTO event_waitlist (
        id, line_account_id, event_id, slot_id, friend_id, identity_key, status,
        party_size, created_at, updated_at, offered_at
      ) VALUES
        ('wait-offer', 'account-a', 'event-a', 'slot-a', 'friend-c', 'friend-c-w', 'offered',
         2, '2026-09-01T04:00:00.000Z', '2026-09-01T05:00:00.000Z', '2026-09-01T05:00:00.000Z'),
        ('wait-done', 'account-a', 'event-a', 'slot-a', 'friend-c', 'friend-c-d', 'converted',
         1, '2026-08-30T00:00:00.000Z', '2026-08-31T00:00:00.000Z', '2026-08-30T01:00:00.000Z'),
        ('wait-lost', 'account-a', 'event-a', 'slot-a', 'friend-c', 'friend-c-e', 'expired',
         1, '2026-08-29T00:00:00.000Z', '2026-08-30T00:00:00.000Z', '2026-08-29T01:00:00.000Z');
    `);

    const data = await getEventOccurrenceApplicants(db, { occurrenceId: 'slot-a', lineAccountId: 'account-a' });

    expect(data?.summary).toMatchObject({
      bookingCount: 3, // confirmed×2 + requested×1(attendedは申込者一覧に出ない)
      waitingCount: 1,
      // 席を消費中 = requested1 + confirmed3 + offered2 = 6
      activeSeats: 6,
      confirmedSeats: 3,
      requestedSeats: 1,
      waitingSeats: 1,
      offeredSeats: 2,
      remainingSeats: 0, // capacity3 - 6 → 0(負にしない)
    });
    // 終了した待ちだけを履歴へ。converted は予約IDを追える。
    expect(data?.waitlistHistory?.map((row) => row.id).sort()).toEqual(['wait-done', 'wait-lost']);
    expect(data?.waitlistHistory?.find((row) => row.id === 'wait-done'))
      .toMatchObject({ status: 'converted', convertedBookingId: 'event-waitlist:wait-done' });
    // 稼働中の待ちは履歴に混ぜない。
    expect(data?.waitlistHistory?.some((row) => row.id === 'wait-a' || row.id === 'wait-offer')).toBe(false);
    // 当日受付: 参加済だけを人数と行で返す。
    expect(data?.attendance).toMatchObject({
      attendedSeats: 1,
      noShowSeats: 0,
      entries: [expect.objectContaining({ id: 'booking-att', status: 'attended', partySize: 1 })],
    });
  });

  test('繰上げURLを本人が承諾すると、回答内容を保った確定予約へ一度だけ変換する', async () => {
    const token = 'valid-offer-token-123456789012345678901234567890';
    await seedOffered(token);
    sqlite.prepare("INSERT INTO account_settings(id,line_account_id,key,value) VALUES('look','account-a','customer.look_v1',?)").run(JSON.stringify({version:1,data:{preset:'line',headingFont:'default',showFullSlots:false,waitlistEnabled:false}}));
    sqlite.prepare(`UPDATE events SET max_bookings_per_friend = NULL WHERE id = 'event-a'`).run();
    const now = new Date('2099-06-01T00:00:00.000Z');

    const first = await acceptEventWaitlistOffer(db, { token, callerLineUserId: 'Ub', now });
    expect(first).toMatchObject({
      kind: 'accepted', newlyConverted: true,
      bookingId: 'event-waitlist:wait-a', friendId: 'friend-b', occurrenceId: 'slot-a',
    });
    expect(sqlite.prepare(
      `SELECT id, status, friend_id, party_size, answer_snapshot_json
         FROM event_bookings WHERE id = 'event-waitlist:wait-a'`,
    ).get()).toEqual({
      id: 'event-waitlist:wait-a', status: 'confirmed', friend_id: 'friend-b',
      party_size: 1, answer_snapshot_json: '{"pet":"ミミ"}',
    });
    expect(sqlite.prepare(`SELECT status FROM event_waitlist WHERE id = 'wait-a'`).get())
      .toEqual({ status: 'converted' });

    const retry = await acceptEventWaitlistOffer(db, { token, callerLineUserId: 'Ub', now });
    expect(retry).toMatchObject({
      kind: 'accepted', newlyConverted: false, bookingId: 'event-waitlist:wait-a',
    });
    expect(sqlite.prepare(`SELECT COUNT(*) AS count FROM event_bookings`).get())
      .toEqual({ count: 1 });
    expect(sqlite.prepare(`SELECT COUNT(*) AS count FROM workflow_steps WHERE process_kind='booking_line_delivery'
      AND subject_id='event-waitlist-accept:event-waitlist:wait-a'`).get()).toEqual({count:1});
    await expect(acceptEventWaitlistOffer(db, { token, callerLineUserId: 'Ub', now: new Date('2099-06-01T04:00:00.000Z') }))
      .resolves.toMatchObject({ kind: 'accepted', newlyConverted: false, bookingId: 'event-waitlist:wait-a' });
  });

  test('移行済み待機者はイベントと枠の編集後に繰り上げても旧snapshotで案内・予約する', async () => {
    seedWaitlist();
    const oldSnapshot = JSON.stringify({
      eventName: '移行時のイベント名',
      venueName: '移行時の会場',
      venueUrl: 'https://example.test/old-map',
      confirmationMessageExtra: '移行時の確認文',
      slotStartsAt: '2099-06-01T01:00:00.000Z',
      slotEndsAt: '2099-06-01T03:00:00.000Z',
      approvalDeadlineHours: 24,
    });
    sqlite.prepare(
      `INSERT INTO event_versions
         (id, event_id, line_account_id, version_number, snapshot_json,
          approval_deadline_hours, published_at)
       VALUES ('event-version:event-a:1', 'event-a', 'account-a', 1, ?, 24,
               '2026-09-01T00:00:00.000Z')`,
    ).run(oldSnapshot);
    sqlite.prepare(
      `UPDATE event_waitlist SET event_version_id = 'event-version:event-a:1',
              event_snapshot_json = ? WHERE id = 'wait-a'`,
    ).run(oldSnapshot);
    sqlite.exec(`
      UPDATE events SET name = '編集後のイベント名', venue_name = '編集後の会場',
             venue_url = 'https://example.test/new-map' WHERE id = 'event-a';
      UPDATE event_slots SET starts_at = '2099-07-01T01:00:00.000Z',
             ends_at = '2099-07-01T03:00:00.000Z' WHERE id = 'slot-a';
    `);

    const sender = vi.fn<EventWaitlistOfferSender>().mockResolvedValue(undefined);
    const promoted = await promoteEventWaitlist(db, {
      occurrenceId: 'slot-a', lineAccountId: 'account-a',
      now: new Date('2026-09-07T00:00:00.000Z'), sender,
    });
    expect(promoted.kind).toBe('promoted');
    expect(sender).toHaveBeenCalledWith(expect.objectContaining({
      eventName: '移行時のイベント名',
      startsAt: '2099-06-01T01:00:00.000Z',
      venueName: '移行時の会場',
      venueUrl: 'https://example.test/old-map',
    }));
    const token = sender.mock.calls[0][0].token;

    await expect(acceptEventWaitlistOffer(db, {
      token, callerLineUserId: 'Ub', now: new Date('2026-09-07T01:00:00.000Z'),
    })).resolves.toMatchObject({
      kind: 'accepted', eventName: '移行時のイベント名',
      startsAt: '2099-06-01T01:00:00.000Z', venueName: '移行時の会場',
    });
    expect(sqlite.prepare(
      `SELECT event_version_id,
              json_extract(event_snapshot_json, '$.eventName') AS event_name,
              json_extract(event_snapshot_json, '$.slotStartsAt') AS slot_starts_at
         FROM event_bookings WHERE id = 'event-waitlist:wait-a'`,
    ).get()).toEqual({
      event_version_id: 'event-version:event-a:1',
      event_name: '移行時のイベント名',
      slot_starts_at: '2099-06-01T01:00:00.000Z',
    });
  });

  test('案内の詳細は本人だけに日時・確保席・残り秒を返し、読み取りでは状態を変えない', async () => {
    const token = 'detail-offer-token-12345678901234567890123456789';
    await seedOffered(token);
    const before = sqlite.prepare(`SELECT * FROM event_waitlist`).all();
    expect(await getEventWaitlistOffer(db, {
      token, callerLineUserId: 'Ub', now: new Date('2099-06-01T00:59:00.000Z'),
    })).toMatchObject({
      waitlistId: 'wait-a', slotId: 'slot-a', eventName: 'しつけ教室',
      startsAt: '2099-06-01T01:00:00.000Z', endsAt: '2099-06-01T03:00:00.000Z',
      partySize: 1, remainingSeconds: 60, canAccept: true,
    });
    expect(await getEventWaitlistOffer(db, { token, callerLineUserId: 'Ua' })).toBeNull();
    expect(await getEventWaitlistOffer(db, { token: '短い鍵', callerLineUserId: 'Ub' })).toBeNull();
    expect(sqlite.prepare(`SELECT * FROM event_waitlist`).all()).toEqual(before);
  });

  test.each([undefined, null])('開始日時のない保存情報でも案内詳細は開催日時を使う：%s', async (slotStartsAt) => {
    const token = 'missing-start-detail-token-12345678901234567890';
    await seedOffered(token);
    sqlite.prepare('UPDATE event_waitlist SET event_snapshot_json = ?').run(JSON.stringify({ slotStartsAt }));
    const before = sqlite.prepare('SELECT * FROM event_waitlist').all();
    expect(await getEventWaitlistOffer(db, { token, callerLineUserId: 'Ub', now: new Date('2099-06-01T00:59:00Z') }))
      .toMatchObject({ startsAt: '2099-06-01T01:00:00.000Z', remainingSeconds: 60, canAccept: true });
    expect(sqlite.prepare('SELECT * FROM event_waitlist').all()).toEqual(before);
  });

  test.each([undefined, null])('開始日時のない保存情報でも承諾は開催日時を使い一度だけ予約する：%s', async (slotStartsAt) => {
    const token = 'missing-start-accept-token-12345678901234567890';
    await seedOffered(token);
    sqlite.prepare('UPDATE event_waitlist SET event_snapshot_json = ?').run(JSON.stringify({ slotStartsAt }));
    const params = { token, callerLineUserId: 'Ub', now: new Date('2099-06-01T00:59:00Z') };
    expect(await acceptEventWaitlistOffer(db, params)).toMatchObject({ kind: 'accepted', newlyConverted: true, startsAt: '2099-06-01T01:00:00.000Z' });
    expect(await acceptEventWaitlistOffer(db, params)).toMatchObject({ kind: 'accepted', newlyConverted: false });
    expect(sqlite.prepare('SELECT COUNT(*) AS count FROM event_bookings').get()).toEqual({ count: 1 });
  });

  test('案内期限のちょうど時刻と期限後は残り0秒で確定不可', async () => {
    const token = 'expired-detail-token-12345678901234567890123456789';
    await seedOffered(token);
    for (const now of ['2099-06-02T00:00:00.000Z', '2099-06-03T00:00:00.000Z']) {
      expect(await getEventWaitlistOffer(db, { token, callerLineUserId: 'Ub', now: new Date(now) }))
        .toMatchObject({ remainingSeconds: 0, canAccept: false });
    }
    sqlite.exec(`UPDATE event_waitlist SET status = 'cancelled'`);
    expect(await getEventWaitlistOffer(db, {
      token, callerLineUserId: 'Ub', now: new Date('2099-06-01T00:00:00.000Z'),
    })).toMatchObject({ status: 'cancelled', canAccept: false });
  });

  test('案内詳細は申込時のsnapshotを使い、削除済み開催回は返さない', async () => {
    const token = 'snapshot-detail-token-12345678901234567890123456789';
    await seedOffered(token);
    sqlite.prepare(`UPDATE event_waitlist SET event_snapshot_json = ?`).run(JSON.stringify({
      eventName: '申込時の名前', slotStartsAt: '2099-05-01T01:00:00.000Z',
      slotEndsAt: '2099-05-01T03:00:00.000Z', venueName: '申込時の会場',
    }));
    expect(await getEventWaitlistOffer(db, { token, callerLineUserId: 'Ub' }))
      .toMatchObject({ eventName: '申込時の名前', startsAt: '2099-05-01T01:00:00.000Z' });
    sqlite.exec(`UPDATE event_slots SET deleted_at = '2026-10-07' WHERE id = 'slot-a'`);
    expect(await getEventWaitlistOffer(db, { token, callerLineUserId: 'Ub' })).toBeNull();
  });

  test('本人の待ちの順番は並べ替え・同時刻のID順に従い、案内済みを数えない', async () => {
    seedWaitlist();
    sqlite.exec(`INSERT INTO event_waitlist
      (id, line_account_id, event_id, slot_id, friend_id, identity_key, status, sort_order, created_at, updated_at)
      VALUES ('ahead', 'account-a', 'event-a', 'slot-a', 'friend-c', 'friend-c', 'waiting', -1, '2026-09-02', '2026-09-02'),
             ('offered', 'account-a', 'event-a', 'slot-a', 'friend-a', 'friend-a', 'offered', -2, '2026-09-01', '2026-09-01');`);
    expect(await getMyEventWaitlist(db, { lineAccountId: 'account-a', callerLineUserId: 'Ub' }))
      .toMatchObject([{ id: 'wait-a', queue_position: 2, source: 'waitlist', venue_url: null }]);
    sqlite.exec(`UPDATE event_waitlist SET sort_order = 1 WHERE id = 'ahead'`);
    expect(await getMyEventWaitlist(db, { lineAccountId: 'account-a', callerLineUserId: 'Ub' }))
      .toMatchObject([{ queue_position: 1 }]);
    sqlite.exec(`UPDATE event_waitlist SET sort_order = 0, created_at = '2026-09-01T01:00:00.000Z' WHERE id = 'ahead'`);
    expect(await getMyEventWaitlist(db, { lineAccountId: 'account-a', callerLineUserId: 'Ub' }))
      .toMatchObject([{ queue_position: 2 }]);
    expect(await getMyEventWaitlist(db, { lineAccountId: 'account-b', callerLineUserId: 'Ub' })).toEqual([]);
  });

  test.each(['waiting', 'offered'])('%sの本人取り下げは席と順番を解放し、再送でも一度だけjobを作る', async status => {
    seedWaitlist();
    sqlite.prepare(`UPDATE event_waitlist SET status = ?`).run(status);
    const params = { lineAccountId: 'account-a', callerLineUserId: 'Ub', waitlistId: 'wait-a' };
    expect(await cancelMyEventWaitlist(db, params)).toBe('cancelled');
    expect(await cancelMyEventWaitlist(db, params)).toBe('cancelled');
    expect(sqlite.prepare(`SELECT status, version FROM event_waitlist`).get()).toEqual({ status: 'cancelled', version: 2 });
    expect(sqlite.prepare(`SELECT COUNT(*) AS count FROM event_waitlist_promotion_jobs`).get()).toEqual({ count: 1 });
    expect(sqlite.prepare(`SELECT version FROM event_slots WHERE id = 'slot-a'`).get()).toEqual({ version: 2 });
    expect(await getMyEventWaitlist(db, params)).toMatchObject([{ queue_position: null }]);
  });

  test('別人・別店は取り下げできず、受諾中や予約化後は409に相当する', async () => {
    seedWaitlist();
    const params = { lineAccountId: 'account-a', callerLineUserId: 'Ub', waitlistId: 'wait-a' };
    expect(await cancelMyEventWaitlist(db, { ...params, callerLineUserId: 'Ua' })).toBe('not_found');
    expect(await cancelMyEventWaitlist(db, { ...params, lineAccountId: 'account-b' })).toBe('not_found');
    for (const status of ['accepted', 'converted', 'expired']) {
      sqlite.prepare(`UPDATE event_waitlist SET status = ?`).run(status);
      expect(await cancelMyEventWaitlist(db, params)).toBe('conflict');
    }
    expect(sqlite.prepare(`SELECT COUNT(*) AS count FROM event_waitlist_promotion_jobs`).get()).toEqual({ count: 0 });
  });

  test('受諾が読み取り後に先に進んだ場合は取り下げが負け、席解放jobを作らない', async () => {
    seedWaitlist();
    db = asD1(sqlite, async query => {
      if (/SET status = 'cancelled'/.test(query)) {
        sqlite.exec(`UPDATE event_waitlist SET status = 'accepted', version = version + 1`);
      }
    });
    expect(await cancelMyEventWaitlist(db, {
      lineAccountId: 'account-a', callerLineUserId: 'Ub', waitlistId: 'wait-a',
    })).toBe('conflict');
    expect(sqlite.prepare(`SELECT COUNT(*) AS count FROM event_waitlist_promotion_jobs`).get()).toEqual({ count: 0 });
    expect(sqlite.prepare(`SELECT version FROM event_slots WHERE id = 'slot-a'`).get()).toEqual({ version: 1 });
  });

  test('同時取り下げが同じ時刻でも、敗者は枠の版を二度進めない', async () => {
    seedWaitlist();
    const params = { lineAccountId: 'account-a', callerLineUserId: 'Ub', waitlistId: 'wait-a', now: new Date('2026-10-07T00:00:00.000Z') };
    const plain = asD1(sqlite);
    let winner: string | undefined;
    db = asD1(sqlite, async query => {
      if (winner === undefined && /SET status = 'cancelled'/.test(query)) {
        winner = await cancelMyEventWaitlist(plain, params);
      }
    });
    expect(await cancelMyEventWaitlist(db, params)).toBe('conflict');
    expect(winner).toBe('cancelled');
    expect(sqlite.prepare(`SELECT version FROM event_slots WHERE id = 'slot-a'`).get()).toEqual({ version: 2 });
    expect(sqlite.prepare(`SELECT COUNT(*) AS count FROM event_waitlist_promotion_jobs`).get()).toEqual({ count: 1 });
  });

  test('繰上げURLが漏れても、別のLINEユーザーは承諾できない', async () => {
    const token = 'private-offer-token-12345678901234567890123456789';
    await seedOffered(token);

    await expect(acceptEventWaitlistOffer(db, {
      token, callerLineUserId: 'Ua', now: new Date('2099-06-01T00:00:00.000Z'),
    })).resolves.toEqual({ kind: 'not_found' });
    expect(sqlite.prepare(`SELECT status FROM event_waitlist WHERE id = 'wait-a'`).get())
      .toEqual({ status: 'offered' });
    expect(sqlite.prepare(`SELECT COUNT(*) AS count FROM event_bookings`).get())
      .toEqual({ count: 0 });
  });

  test.each(['2099-06-01T01:00:00.000Z', '2099-06-01T04:00:00.000Z'])('開催開始以降は、長い回答期限が残っていても確定しない：%s', async (now) => {
    const token = 'started-offer-token-12345678901234567890123456789';
    await seedOffered(token);
    await expect(acceptEventWaitlistOffer(db, { token, callerLineUserId: 'Ub', now: new Date(now) }))
      .resolves.toMatchObject({ kind: 'expired' });
    expect(sqlite.prepare('SELECT COUNT(*) AS n FROM event_bookings').get()).toEqual({ n: 0 });
    expect(sqlite.prepare("SELECT COUNT(*) AS n FROM workflow_steps WHERE process_kind='booking_line_delivery'").get()).toEqual({ n: 0 });
  });

  test('既存の長い案内期限でも、開催開始後の読取では承諾できない', async () => {
    const token = 'started-detail-token-12345678901234567890123456789';
    await seedOffered(token);
    const detail = await getEventWaitlistOffer(db, { token, callerLineUserId: 'Ub', now: new Date('2099-06-01T01:00:00.000Z') });
    expect(detail).toMatchObject({ canAccept: false, remainingSeconds: 0 });
  });

  test('24時間より前に開催する案内は、開催開始までに回答期限を切る', async () => {
    seedWaitlist();
    const sender = vi.fn<EventWaitlistOfferSender>().mockResolvedValue(undefined);
    const result = await promoteEventWaitlist(db, {
      occurrenceId: 'slot-a', lineAccountId: 'account-a', now: new Date('2099-06-01T00:00:00.000Z'), sender,
    });
    expect(result.kind).toBe('promoted');
    expect(sender.mock.calls[0][0].expiresAt).toBe('2099-06-01T01:00:00.000Z');
    expect(sqlite.prepare("SELECT offer_expires_at FROM event_waitlist WHERE id='wait-a'").get())
      .toEqual({ offer_expires_at: '2099-06-01T01:00:00.000Z' });
  });

  test('事前読取の後に開催を過去へ変更しても、確定のSQLで止める', async () => {
    const token = 'raced-start-token-12345678901234567890123456789';
    await seedOffered(token);
    let changed = false;
    const raced = asD1(sqlite, async (sql) => {
      if (!changed && sql.includes("SET status = 'accepted'")) {
        changed = true;
        sqlite.prepare("UPDATE event_slots SET starts_at='2099-05-31T23:00:00.000Z' WHERE id='slot-a'").run();
      }
    });
    expect(await acceptEventWaitlistOffer(raced, { token, callerLineUserId: 'Ub', now: new Date('2099-06-01T00:00:00.000Z') }))
      .toEqual({ kind: 'unavailable' });
    expect(changed).toBe(true);
    expect(sqlite.prepare('SELECT COUNT(*) AS n FROM event_bookings').get()).toEqual({ n: 0 });
  });

  test('期限切れの繰上げURLは失効させ、次の候補を案内するjobを残す', async () => {
    const token = 'expired-offer-token-12345678901234567890123456789';
    await seedOffered(token, '2099-05-31T23:59:59.000Z');

    await expect(acceptEventWaitlistOffer(db, {
      token, callerLineUserId: 'Ub', now: new Date('2099-06-01T00:00:00.000Z'),
    })).resolves.toEqual({ kind: 'expired' });
    expect(sqlite.prepare(`SELECT status FROM event_waitlist WHERE id = 'wait-a'`).get())
      .toEqual({ status: 'expired' });
    expect(sqlite.prepare(
      `SELECT status, source_key FROM event_waitlist_promotion_jobs`,
    ).get()).toEqual({ status: 'pending', source_key: 'waitlist:wait-a:offer-expired' });
  });

  test('empty / forbidden: 空の開催回と所属外アカウントを区別する', async () => {
    await expect(getEventOccurrenceApplicants(db, {
      occurrenceId: 'slot-empty', lineAccountId: 'account-a',
    })).resolves.toMatchObject({ summary: { bookingCount: 0, waitingCount: 0 }, applicants: [] });
    await expect(getEventOccurrenceApplicants(db, {
      occurrenceId: 'slot-a', lineAccountId: 'account-b',
    })).resolves.toBeNull();
  });

  test('normal / conflict: 先頭へ24時間だけ保留し、同じ版では二重に繰り上げない', async () => {
    seedBooking();
    seedWaitlist();
    sqlite.prepare("INSERT INTO account_settings(id,line_account_id,key,value) VALUES('look','account-a','customer.look_v1',?)").run(JSON.stringify({version:1,data:{preset:'line',headingFont:'default',showFullSlots:false,waitlistEnabled:false}}));
    const sender = vi.fn<EventWaitlistOfferSender>().mockResolvedValue(undefined);
    const now = new Date('2026-09-07T00:00:00.000Z');
    const promoted = await promoteEventWaitlist(db, {
      occurrenceId: 'slot-a', lineAccountId: 'account-a', expectedVersion: 1, now, sender,
    });
    expect(promoted).toMatchObject({
      kind: 'promoted', occurrenceVersion: 2,
      promoted: { waitlistId: 'wait-a', friendId: 'friend-b', partySize: 1, status: 'offered' },
    });
    expect(sender).toHaveBeenCalledOnce();
    const sent = sender.mock.calls[0][0];
    expect(sent.expiresAt).toBe('2026-09-08T00:00:00.000Z');
    const stored = sqlite.prepare(
      `SELECT status, offer_token_hash, notified_at FROM event_waitlist WHERE id = 'wait-a'`,
    ).get() as { status: string; offer_token_hash: string; notified_at: string };
    expect(stored.status).toBe('offered');
    expect(stored.offer_token_hash).not.toBe(sent.token);
    expect(stored.notified_at).toBe(now.toISOString());

    await expect(promoteEventWaitlist(db, {
      occurrenceId: 'slot-a', lineAccountId: 'account-a', expectedVersion: 1, now, sender,
    })).resolves.toEqual({ kind: 'conflict', currentVersion: 2 });
  });

  test('同じ枠に成立済み予約があれば、本人上限なしでも再度繰り上げない', async () => {
    seedBooking();
    seedWaitlist();
    sqlite.exec(`UPDATE events SET max_bookings_per_friend = NULL;
                UPDATE event_bookings SET identity_key = 'friend-b' WHERE id = 'booking-a';`);
    const before = sqlite.prepare(`SELECT * FROM event_waitlist`).all();
    const sender = vi.fn<EventWaitlistOfferSender>().mockResolvedValue(undefined);
    expect(await promoteEventWaitlist(db, {
      occurrenceId: 'slot-a', lineAccountId: 'account-a', sender,
    })).toMatchObject({ kind: 'noop', reason: 'applicant_ineligible' });
    expect(sender).not.toHaveBeenCalled();
    expect(sqlite.prepare(`SELECT * FROM event_waitlist`).all()).toEqual(before);
  });

  test('繰上げ候補の読み取り後に別枠の予約が成立しても、案内確保の文で本人上限を守る', async () => {
    seedWaitlist();
    sqlite.exec(`UPDATE events SET max_bookings_per_friend = 1`);
    let reached!: () => void;
    let resume!: () => void;
    const ready = new Promise<void>(resolve => { reached = resolve; });
    const released = new Promise<void>(resolve => { resume = resolve; });
    db = asD1(sqlite, async query => {
      if (/SET status = 'offered'/.test(query)) { reached(); await released; }
    });
    const before = sqlite.prepare(`SELECT * FROM event_waitlist`).all();
    const sender = vi.fn<EventWaitlistOfferSender>().mockResolvedValue(undefined);
    const promotion = promoteEventWaitlist(db, {
      occurrenceId: 'slot-a', lineAccountId: 'account-a', sender,
    });
    await ready;
    sqlite.exec(`INSERT INTO event_bookings
      (id, line_account_id, event_id, slot_id, friend_id, identity_key, status, requested_at)
      VALUES ('other-booking', 'account-a', 'event-a', 'slot-empty', 'friend-b',
              'friend-b', 'confirmed', '2026-09-01T00:00:00.000Z')`);
    resume();
    expect(await promotion).toMatchObject({ kind: 'noop', reason: 'applicant_ineligible' });
    expect(sender).not.toHaveBeenCalled();
    expect(sqlite.prepare(`SELECT * FROM event_waitlist`).all()).toEqual(before);
  });

  test('別枠で同一人物に保留中の席がある場合も、本人上限を超えて案内しない', async () => {
    seedWaitlist();
    sqlite.exec(`UPDATE events SET max_bookings_per_friend = 1;
      INSERT INTO event_waitlist (id, line_account_id, event_id, slot_id, friend_id, identity_key,
        status, offered_at, offer_expires_at, created_at, updated_at)
      VALUES ('other-offer', 'account-a', 'event-a', 'slot-empty', 'friend-b', 'friend-b',
        'offered', '2026-09-01', '2099-05-01', '2026-09-01', '2026-09-01')`);
    const sender = vi.fn<EventWaitlistOfferSender>().mockResolvedValue(undefined);
    expect(await promoteEventWaitlist(db, {
      occurrenceId: 'slot-a', lineAccountId: 'account-a', sender,
    })).toMatchObject({ kind: 'noop', reason: 'applicant_ineligible' });
    expect(sender).not.toHaveBeenCalled();
    expect(sqlite.prepare(`SELECT status FROM event_waitlist WHERE id = 'wait-a'`).get())
      .toEqual({ status: 'waiting' });
  });

  test('通知の応答不明は案内中を保ち、台帳で確認待ちにする', async () => {
    seedBooking();
    seedWaitlist();
    await expect(promoteEventWaitlist(db, {
      occurrenceId: 'slot-a', lineAccountId: 'account-a', expectedVersion: 1,
      now: new Date('2026-09-07T00:00:00.000Z'),
      sender: async () => { throw new Error('LINE temporary error'); },
    })).rejects.toThrow('LINE temporary error');
    expect(sqlite.prepare(
      `SELECT status, offered_at, offer_expires_at, offer_token_hash FROM event_waitlist WHERE id = 'wait-a'`,
    ).get()).toEqual({ status: 'offered', offered_at: '2026-09-07T00:00:00.000Z', offer_expires_at: '2026-09-08T00:00:00.000Z', offer_token_hash: expect.any(String) });
    expect(sqlite.prepare(`SELECT status,retryable,error_code FROM notification_deliveries`).get())
      .toEqual({status:'failed',retryable:0,error_code:'delivery_unknown'});
  });

  test.each(['accepted', 'offered'])('空席確認後に増えた%sの保留人数も確保のSQLで数える', async status => {
    seedWaitlist();
    sqlite.exec(`UPDATE event_waitlist SET party_size = 2`);
    const before = sqlite.prepare(`SELECT * FROM event_waitlist WHERE id = 'wait-a'`).get();
    // offeredは期限切れでも、失効処理前の保留行として席数へ含める。
    db = asD1(sqlite, async query => {
      if (!/SET status = 'offered'/.test(query)) return;
      sqlite.prepare(`INSERT INTO event_waitlist
        (id, line_account_id, event_id, slot_id, friend_id, identity_key, status,
         party_size, offered_at, offer_expires_at, created_at, updated_at)
        VALUES ('held', 'account-a', 'event-a', 'slot-a', 'friend-c', 'friend-c', ?,
          2, '2026-09-01', '2026-09-02', '2026-09-01', '2026-09-01')`).run(status);
    });
    const sender = vi.fn<EventWaitlistOfferSender>().mockResolvedValue(undefined);
    expect(await promoteEventWaitlist(db, {
      occurrenceId: 'slot-a', lineAccountId: 'account-a', sender,
      now: new Date('2026-09-07T00:00:00.000Z'),
    })).toMatchObject({ kind: 'noop', reason: 'party_too_large' });
    expect(sender).not.toHaveBeenCalled();
    expect(sqlite.prepare(`SELECT * FROM event_waitlist WHERE id = 'wait-a'`).get()).toEqual(before);
  });

  test.each([1, null])('空席確認後に定員が%sへ変わったら古い容量で案内しない', async capacity => {
    seedWaitlist();
    sqlite.exec(`UPDATE event_waitlist SET party_size = 2`);
    const before = sqlite.prepare(`SELECT * FROM event_waitlist`).all();
    db = asD1(sqlite, async query => {
      if (/SET status = 'offered'/.test(query)) {
        sqlite.prepare(`UPDATE event_slots SET capacity = ? WHERE id = 'slot-a'`).run(capacity);
      }
    });
    const sender = vi.fn<EventWaitlistOfferSender>().mockResolvedValue(undefined);
    expect(await promoteEventWaitlist(db, {
      occurrenceId: 'slot-a', lineAccountId: 'account-a', sender,
    })).toMatchObject({ kind: 'noop', reason: capacity == null ? 'no_capacity' : 'party_too_large' });
    expect(sender).not.toHaveBeenCalled();
    expect(sqlite.prepare(`SELECT * FROM event_waitlist`).all()).toEqual(before);
  });

  test('暗号化済みトークンだけのアカウントを送信先なしと誤判定しない', async () => {
    sqlite.prepare(
      `UPDATE line_accounts
          SET channel_access_token = '', channel_access_token_encrypted = 'invalid-ciphertext'
        WHERE id = 'account-a'`,
    ).run();
    const sender = createEventWaitlistOfferSender(db, {});

    await expect(sender({
      waitlistId: 'wait-a',
      lineAccountId: 'account-a',
      friendId: 'friend-a',
      eventName: 'しつけ教室',
      startsAt: '2099-06-01T01:00:00.000Z',
      venueName: '教室A',
      venueUrl: null,
      token: 'offer-token',
      expiresAt: '2099-06-02T01:00:00.000Z',
    })).rejects.not.toThrow('waitlist_notification_destination_missing');
  });

  test('EV-C01: offered保存後・送信前で落ちても次の回に一度だけ案内する', async () => {
    seedWaitlist();
    const now = new Date('2026-09-07T00:00:00.000Z');
    const sender = vi.fn<EventWaitlistOfferSender>().mockResolvedValue(undefined);
    let crash = true;
    const interrupted = asD1(sqlite, async query => {
      if (crash && ((query.includes('UPDATE notification_deliveries') && query.includes('attempts'))
        || (query.includes('UPDATE event_slots') && !query.includes('offer_token_hash')))) {
        crash = false;
        throw new Error('injected before send');
      }
    });
    await expect(promoteEventWaitlist(interrupted, {
      occurrenceId: 'slot-a', lineAccountId: 'account-a', now, sender,
    })).rejects.toThrow('injected before send');
    expect(sender).not.toHaveBeenCalled();
    await processEventWaitlistPromotionJobs(db, { now, sender });
    expect(sender).toHaveBeenCalledTimes(1);
    expect(sqlite.prepare("SELECT notified_at FROM event_waitlist WHERE id='wait-a'").get()).toEqual({ notified_at: now.toISOString() });
    await processEventWaitlistPromotionJobs(db, { now, sender });
    expect(sender).toHaveBeenCalledTimes(1);
  });

  test('Cron: 送信の結果不明は台帳に残し、jobが再開しても二度送らない', async () => {
    seedBooking();
    seedWaitlist();
    sqlite.prepare(`UPDATE event_bookings SET status = 'cancelled' WHERE id = 'booking-a'`).run();
    const now = new Date('2026-09-07T00:00:00.000Z');
    expect(await enqueueEventWaitlistPromotion(db, {
      lineAccountId: 'account-a', eventId: 'event-a', occurrenceId: 'slot-a',
      sourceKey: 'booking:booking-a:cancelled', now,
    })).toBe(true);
    expect(await enqueueEventWaitlistPromotion(db, {
      lineAccountId: 'account-a', eventId: 'event-a', occurrenceId: 'slot-a',
      sourceKey: 'booking:booking-a:cancelled', now,
    })).toBe(false);

    const first = await processEventWaitlistPromotionJobs(db, {
      now, sender: async () => { throw new Error('temporary'); },
    });
    expect(first).toEqual({ processed: 1, promoted: 0, retried: 1 });
    expect(sqlite.prepare(
      `SELECT status, attempts, last_error FROM event_waitlist_promotion_jobs`,
    ).get()).toEqual({ status: 'retryable_failed', attempts: 1, last_error: 'temporary' });

    const retryAt = new Date(now.getTime() + 2 * 60_000);
    const retrySender = vi.fn<EventWaitlistOfferSender>().mockResolvedValue(undefined);
    const second = await processEventWaitlistPromotionJobs(db, {
      now: retryAt, sender: retrySender,
    });
    expect(second).toEqual({ processed: 1, promoted: 0, retried: 0 });
    expect(retrySender).not.toHaveBeenCalled();
    expect(sqlite.prepare(`SELECT status, retryable, error_code FROM notification_deliveries`).get())
      .toEqual({ status: 'failed', retryable: 0, error_code: 'delivery_unknown' });
    expect(sqlite.prepare(`SELECT status FROM event_waitlist_promotion_jobs`).get())
      .toEqual({ status: 'completed' });
  });

  test('EV-C01: 受理後・成功保存前の中断は確認待ちに残し再送しない', async () => {
    seedWaitlist();
    const now = new Date('2026-09-07T00:00:00.000Z');
    const sender = vi.fn<EventWaitlistOfferSender>().mockResolvedValue(undefined);
    const interrupted = asD1(sqlite, async query => {
      if (query.includes('UPDATE notification_deliveries') && query.includes("status = 'provider_accepted'")) throw new Error('injected accepted ack crash');
    });
    await expect(promoteEventWaitlist(interrupted, { occurrenceId: 'slot-a', lineAccountId: 'account-a', now, sender })).rejects.toThrow('injected accepted ack crash');
    expect(sender).toHaveBeenCalledTimes(1);
    await processEventWaitlistPromotionJobs(db, { now, sender });
    expect(sender).toHaveBeenCalledTimes(1);
    expect(sqlite.prepare('SELECT status,retryable,error_code FROM notification_deliveries').get())
      .toEqual({ status:'failed',retryable:0,error_code:'delivery_unknown' });
  });

  test('EV-C01: 旧版の送信開始不明な案内は自動で送らず運用者に見せる', async () => {
    await seedOffered('legacy-unknown-token');
    sqlite.exec("UPDATE event_waitlist SET notified_at=NULL WHERE id='wait-a'");
    const now = new Date('2026-09-07T00:00:00.000Z');
    const sender = vi.fn<EventWaitlistOfferSender>().mockResolvedValue(undefined);
    await processEventWaitlistPromotionJobs(db, { now, sender });
    await processEventWaitlistPromotionJobs(db, { now, sender });
    expect(sender).not.toHaveBeenCalled();
    expect(sqlite.prepare('SELECT status,retryable,error_code FROM notification_deliveries').all())
      .toEqual([{ status:'failed',retryable:0,error_code:'delivery_unknown' }]);
  });

  test('EV-C02: expired保存後・次job登録前で落ちても次の回に次の人へ案内する', async () => {
    await seedOffered('expiry-crash-token', '2026-09-06T00:00:00.000Z');
    sqlite.exec(`INSERT INTO event_waitlist
      (id,line_account_id,event_id,slot_id,friend_id,identity_key,status,created_at,updated_at)
      VALUES ('wait-next','account-a','event-a','slot-a','friend-c','friend-c','waiting','2026-09-02','2026-09-02')`);
    const now = new Date('2026-09-07T00:00:00.000Z');
    const sender = vi.fn<EventWaitlistOfferSender>().mockResolvedValue(undefined);
    const interrupted = asD1(sqlite, async query => {
      if (query.includes('INSERT OR IGNORE INTO event_waitlist_promotion_jobs')) throw new Error('injected enqueue crash');
    });
    await expect(processEventWaitlistPromotionJobs(interrupted, { now, sender })).rejects.toThrow('injected enqueue crash');
    expect(sender).not.toHaveBeenCalled();
    await processEventWaitlistPromotionJobs(db, { now, sender });
    expect(sender).toHaveBeenCalledTimes(1);
    expect(sqlite.prepare("SELECT status FROM event_waitlist WHERE id='wait-next'").get()).toEqual({status:'offered'});
    await processEventWaitlistPromotionJobs(db, { now, sender });
    expect(sender).toHaveBeenCalledTimes(1);
  });

  test('開催後は自動繰り上げしない', async () => {
    sqlite.exec(`
      INSERT INTO event_waitlist (
        id, line_account_id, event_id, slot_id, friend_id, identity_key, status,
        created_at, updated_at
      ) VALUES (
        'wait-past', 'account-a', 'event-a', 'slot-past', 'friend-b', 'friend-b',
        'waiting', '2020-05-01T00:00:00.000Z', '2020-05-01T00:00:00.000Z'
      );
    `);
    const sender = vi.fn<EventWaitlistOfferSender>().mockResolvedValue(undefined);
    await expect(promoteEventWaitlist(db, {
      occurrenceId: 'slot-past', lineAccountId: 'account-a', expectedVersion: 1,
      now: new Date('2026-09-07T00:00:00.000Z'), sender,
    })).resolves.toMatchObject({ kind: 'noop', reason: 'occurrence_started' });
    expect(sender).not.toHaveBeenCalled();
  });

  test('24時間の保留が切れたら履歴を残して次の候補へ進む', async () => {
    sqlite.exec(`
      INSERT INTO event_waitlist (
        id, line_account_id, event_id, slot_id, friend_id, identity_key, status,
        offered_at, offer_expires_at, offer_token_hash, notified_at,
        created_at, updated_at
      ) VALUES (
        'wait-old', 'account-a', 'event-a', 'slot-a', 'friend-b', 'friend-b', 'offered',
        '2026-09-05T00:00:00.000Z', '2026-09-06T00:00:00.000Z', 'old-hash',
        '2026-09-05T00:00:00.000Z', '2026-09-01T00:00:00.000Z', '2026-09-05T00:00:00.000Z'
      );
      INSERT INTO event_waitlist (
        id, line_account_id, event_id, slot_id, friend_id, identity_key, status,
        created_at, updated_at
      ) VALUES (
        'wait-next', 'account-a', 'event-a', 'slot-a', 'friend-c', 'friend-c', 'waiting',
        '2026-09-02T00:00:00.000Z', '2026-09-02T00:00:00.000Z'
      );
    `);
    const sender = vi.fn<EventWaitlistOfferSender>().mockResolvedValue(undefined);
    const result = await processEventWaitlistPromotionJobs(db, {
      now: new Date('2026-09-07T00:00:00.000Z'), sender,
    });
    expect(result).toEqual({ processed: 1, promoted: 1, retried: 0 });
    expect(sqlite.prepare(
      `SELECT id, status FROM event_waitlist ORDER BY created_at`,
    ).all()).toEqual([
      { id: 'wait-old', status: 'expired' },
      { id: 'wait-next', status: 'offered' },
    ]);
    expect(sqlite.prepare(`SELECT version FROM event_slots WHERE id = 'slot-a'`).get())
      .toEqual({ version: 3 });
  });

  test('同じ期待版の並べ替えが並走したら一件だけ確定し、敗者は競合になる', async () => {
    seedWaitlist();
    sqlite.exec(`
      INSERT INTO event_waitlist (
        id, line_account_id, event_id, slot_id, friend_id, identity_key, status,
        created_at, updated_at
      ) VALUES
        ('wait-b', 'account-a', 'event-a', 'slot-a', 'friend-c', 'friend-c', 'waiting',
          '2026-09-02T00:00:00.000Z', '2026-09-02T00:00:00.000Z'),
        ('wait-c', 'account-a', 'event-a', 'slot-a', 'friend-a', 'friend-a', 'waiting',
          '2026-09-03T00:00:00.000Z', '2026-09-03T00:00:00.000Z');
    `);
    const plainDb = asD1(sqlite);
    let winner: Awaited<ReturnType<typeof reorderEventWaitlist>> | undefined;
    db = asD1(sqlite, async (query) => {
      // Aのbatchが始まる直前でBを最後まで通し、Aを後から再開させる。
      if (winner === undefined && /UPDATE event_waitlist/.test(query)) {
        winner = await reorderEventWaitlist(plainDb, {
          occurrenceId: 'slot-a', lineAccountId: 'account-a',
          orderedIds: ['wait-c', 'wait-a', 'wait-b'], expectedVersion: 1,
        });
      }
    });
    const loser = await reorderEventWaitlist(db, {
      occurrenceId: 'slot-a', lineAccountId: 'account-a',
      orderedIds: ['wait-b', 'wait-c', 'wait-a'], expectedVersion: 1,
    });
    expect(winner).toMatchObject({ kind: 'reordered', occurrenceVersion: 2 });
    expect(loser).toEqual({ kind: 'conflict', currentVersion: 2 });
    // 勝者の順番だけが残り、版は1つだけ進む。
    expect(sqlite.prepare(`SELECT id FROM event_waitlist ORDER BY sort_order, created_at`).all())
      .toEqual([{ id: 'wait-c' }, { id: 'wait-a' }, { id: 'wait-b' }]);
    expect(sqlite.prepare(`SELECT version FROM event_slots WHERE id = 'slot-a'`).get())
      .toEqual({ version: 2 });
  });
});
