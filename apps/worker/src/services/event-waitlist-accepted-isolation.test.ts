import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { logger } from '@line-crm/shared/server';
import { acceptedFixture, audits, now, row } from './event-waitlist-test-utils/accepted-fixture.js';
import { recoverAcceptedEventWaitlist } from './event-waitlist-accepted-recovery.js';
import { enqueueEventWaitlistPromotion, processEventWaitlistPromotionJobs } from './event-waitlist.js';
import type { EventWaitlistOfferSender } from './event-waitlist-sender.js';

let f: ReturnType<typeof acceptedFixture>;
beforeEach(() => {
  f = acceptedFixture();
  vi.spyOn(logger, 'error').mockImplementation(() => {});
  vi.stubGlobal('fetch', vi.fn(() => { throw Error('外部送信は禁止'); }));
});
afterEach(() => { f.raw.close(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });
function failFirstRecovery() {
  f.raw.exec(`CREATE TRIGGER ignore_first_recovery BEFORE UPDATE ON event_waitlist
    WHEN OLD.id='w' AND NEW.status='expired' BEGIN SELECT RAISE(IGNORE); END;`);
}
async function healthyJob() {
  f.raw.exec(`INSERT INTO event_slots(id,event_id,starts_at,ends_at,capacity)
    VALUES('healthy','e','2099-06-02T01:00:00.000Z','2099-06-02T03:00:00.000Z',1);
    INSERT INTO event_waitlist(id,line_account_id,event_id,slot_id,friend_id,identity_key,status,party_size,created_at,updated_at)
    VALUES('healthy-wait','a','e','healthy','next','next','waiting',1,'2099-01-01','2099-01-01');`);
  await enqueueEventWaitlistPromotion(f.db, { lineAccountId: 'a', eventId: 'e', occurrenceId: 'healthy', sourceKey: 'synthetic-job', now });
}

it('回収のbatch失敗でも次の行を回収し、cursorを進めて次の周回で再試行する', async () => {
  failFirstRecovery();
  f.raw.exec(`INSERT INTO event_waitlist(id,line_account_id,event_id,slot_id,friend_id,identity_key,status,party_size,offer_token_hash,offer_expires_at,created_at,updated_at)
    VALUES('z','a','e','s','next','next','accepted',1,'synthetic-hash','2099-01-01','2099-01-01','2099-01-01');`);
  expect(await recoverAcceptedEventWaitlist(f.db, { now })).toMatchObject({ scanned: 2, expired: 1 });
  expect(row(f)).toEqual({ status: 'accepted', version: 1 });
  expect(f.raw.prepare("SELECT status,version FROM event_waitlist WHERE id='z'").get()).toEqual({ status: 'expired', version: 2 });
  expect(audits(f)).toHaveLength(1);
  expect(f.raw.prepare("SELECT value FROM platform_settings WHERE key='events.accepted_waitlist_recovery_cursor'").get()).toEqual({ value: 'z' });
  expect(logger.error).toHaveBeenCalledWith('events.waitlist.recovery_row_failed', { waitlistRecovery: { id: 'w', decision: 'expired' } });
  expect(vi.mocked(logger.error).mock.calls).toHaveLength(1);
  f.raw.exec('DROP TRIGGER ignore_first_recovery');
  await recoverAcceptedEventWaitlist(f.db, { now }); // 末尾から先頭へ戻る。
  expect(await recoverAcceptedEventWaitlist(f.db, { now })).toMatchObject({ expired: 1 });
  expect(row(f)).toEqual({ status: 'expired', version: 2 });
});

it('回収のbatchが失敗しても同じtickのpromotion jobを処理する', async () => {
  failFirstRecovery(); await healthyJob();
  const sender = vi.fn<EventWaitlistOfferSender>(async () => {});
  expect(await processEventWaitlistPromotionJobs(f.db, { now, sender })).toMatchObject({ processed: 1, promoted: 1 });
  expect(row(f)).toEqual({ status: 'accepted', version: 1 });
  expect(sender).toHaveBeenCalledTimes(1);
  expect(sender.mock.calls[0]?.[0]).toMatchObject({ waitlistId: 'healthy-wait' });
  expect(fetch).not.toHaveBeenCalled();
});

it('回収全体の読取失敗でも同じtickのpromotion jobを処理し、例外本文をログへ出さない', async () => {
  await healthyJob();
  const prepare = f.db.prepare.bind(f.db);
  vi.spyOn(f.db, 'prepare').mockImplementation(sql => {
    if (sql === 'SELECT value FROM platform_settings WHERE key = ?') throw Error('非公開の例外本文');
    return prepare(sql);
  });
  const sender = vi.fn<EventWaitlistOfferSender>(async () => {});
  expect(await processEventWaitlistPromotionJobs(f.db, { now, sender })).toMatchObject({ processed: 1, promoted: 1 });
  expect(sender).toHaveBeenCalledTimes(1);
  expect(logger.error).toHaveBeenCalledWith('events.waitlist.accepted_recovery_failed');
  expect(JSON.stringify(vi.mocked(logger.error).mock.calls)).not.toContain('非公開の例外本文');
  expect(fetch).not.toHaveBeenCalled();
});

it('DBの一部だけを差し替えた読み込みでも、回収を呼ぶまではSQL補助関数を評価しない', async () => {
  vi.resetModules();
  vi.doMock('@line-crm/db', () => ({}));
  try {
    const loaded = await import('./event-waitlist-accepted-recovery.js');
    expect(typeof loaded.recoverAcceptedEventWaitlist).toBe('function');
  } finally {
    vi.doUnmock('@line-crm/db');
    vi.resetModules();
  }
});
