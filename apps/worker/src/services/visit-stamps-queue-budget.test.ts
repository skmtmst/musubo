import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { countD1Calls } from '../test-utils/d1-call-counter.js';
import { createSwitchFixture, slotSettings, type SwitchFixture } from '../test-utils/visit-stamp-switch-fixture.js';
import type { Env } from '../worker-env.js';
import { grantStamps, processVisitStampQueue, stampWallet } from './visit-stamps.js';
import { issueStampQr, redeemStampQr } from './visit-stamp-qr.js';

let fx: SwitchFixture;
beforeEach(async () => {
  fx = await createSwitchFixture();
  fx.f.raw.exec(`UPDATE line_accounts SET liff_id='liff-shop',login_channel_id='login-shop';
    INSERT INTO rt_organizations(id,account_id,name) VALUES ('org','shop','試験組織');
    INSERT INTO rt_stores(id,organization_id,name,code,line_account_id) VALUES ('store','org','試験店','STORE','shop');`);
});
afterEach(() => { fx.f.raw.close(); });

/** 1回の起動の上限（Workers Paid の既定 10,000 回、Free は 1,000 回）に対し、自動処理1回で使ってよい回数。 */
const RUN_CEILING = 3000;

function visit(id: string, friendId: string) {
  fx.f.raw.prepare(`INSERT INTO rt_reservations(id,store_id,source,customer_name,guest_count,starts_at,ends_at,status,line_uid)
    VALUES (?,'store','walk_in','来店者',1,datetime('now','-1 hour'),datetime('now'),'visited',?)`).run(id, `U-${friendId}`);
}
const queued = () => (fx.f.raw.prepare('SELECT COUNT(*) n FROM visit_stamp_visit_queue').get() as { n: number }).n;
const issuedTotal = (friendId: string) =>
  (fx.f.raw.prepare('SELECT COALESCE(SUM(i.progress),0) n FROM visit_stamp_issued_cards i JOIN visit_stamp_series_members m ON m.id=i.member_id WHERE m.friend_id=?').get(friendId) as { n: number }).n;
const autoEntries = (visitId: string) =>
  fx.f.raw.prepare("SELECT delta FROM visit_stamp_entries WHERE idempotency_key=? AND kind='visit'").all(`auto:restaurant:${visitId}`) as Array<{ delta: number }>;

describe('自動の来店が続いた時の1回の起動の問い合わせ回数', () => {
  it('残りの多い人が続いても1回の起動で決めた回数を超えず、残りは次の回に回し、来店を失わず二重にも付けない', async () => {
    const card = await fx.legacyCard('小さなカード', slotSettings(5));
    const holders: Array<{ friendId: string; balance: number }> = [];
    for (let i = 0; i < 24; i++) holders.push({ friendId: `normal${i}`, balance: 3 });
    for (let i = 0; i < 6; i++) holders.push({ friendId: `many${i}`, balance: 280 });
    holders.push({ friendId: 'huge', balance: 2000 });
    for (const h of holders) { fx.friend(h.friendId); await fx.grant(card, h.friendId, h.balance); }
    await fx.upgrade();
    holders.forEach((h, i) => visit(`v${i}`, h.friendId));
    expect(queued()).toBe(holders.length);

    const env = (db: D1Database) => ({ DB: db, VISIT_STAMP_MILESTONE_ENABLED: 'true' }) as Env['Bindings'];
    const perRun: number[] = [];
    for (let run = 0; run < 100 && queued() > 0; run++) {
      const counter = countD1Calls(fx.f.db);
      await processVisitStampQueue(env(counter.db));
      perRun.push(counter.count);
    }
    expect(queued()).toBe(0);
    expect(perRun.length).toBeGreaterThan(1);
    expect(Math.max(...perRun)).toBeLessThanOrEqual(RUN_CEILING);
    holders.forEach((h, i) => {
      const entries = autoEntries(`v${i}`);
      expect(entries).toHaveLength(1);
      expect(issuedTotal(h.friendId)).toBe(h.balance + entries[0].delta);
    });
  }, 120_000);
});

describe('ふつうの1人の操作で使う問い合わせ回数', () => {
  it('店の押印・お客さまの画面の表示・QR の押印は、どれも Free の上限 1,000 回の半分にも届かない', async () => {
    const card = await fx.legacyCard('カード', slotSettings(5));
    for (const id of ['store', 'liff', 'qr']) { fx.friend(id); await fx.grant(card, id, 3); }
    await fx.upgrade();
    for (const id of ['store', 'liff', 'qr']) await stampWallet(fx.f.db, card, id, 'shop');

    const storeGrant = countD1Calls(fx.f.db);
    await grantStamps(storeGrant.db, { cardId: card, friendId: 'store', accountId: 'shop', count: 1, kind: 'manual', reason: '来店', actorId: 'staff', requestId: 'store-visit' });
    const liffRead = countD1Calls(fx.f.db);
    await stampWallet(liffRead.db, card, 'liff', 'shop');
    const qr = await issueStampQr(fx.f.db, card, 'shop', 'staff', 'storefront', { requestId: 'qr-issue', sessionId: 'storefront' });
    const qrRedeem = countD1Calls(fx.f.db);
    await redeemStampQr(qrRedeem.db, 'shop', 'qr', new URL(qr.url).searchParams.get('token')!, 'qr-redeem');

    expect(storeGrant.count).toBeLessThan(500);
    expect(liffRead.count).toBeLessThan(500);
    expect(qrRedeem.count).toBeLessThan(500);
  });
});
