import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createSwitchFixture, slotSettings, type SwitchFixture } from '../test-utils/visit-stamp-switch-fixture.js';
import { StampError } from './visit-stamp-rules.js';
import { applyPaperStamps, inspectStampWallet, offerStampReward, reconcileStampVisit, requestPaperStamps, reverseStampEntry, revokeStampWallet, stampWallet } from './visit-stamps.js';
import { restoreMilestoneEntry } from './visit-stamp-corrections.js';
import { useLegacyStampCorrection } from './visit-stamp-legacy-use.js';
import { issueStampQr, redeemStampQr } from './visit-stamp-qr.js';
import { closeExpiredLegacyStamp } from './visit-stamp-legacy-transition.js';
import { deleteCustomerData } from './customer-data-deletion.js';
import { stampOwnedOperation } from './visit-stamp-history.js';
import { applyAwardChunk, LEGACY_TRANSFER_PAGES_PER_TOUCH, type AwardOperation } from './visit-stamp-awards.js';
import { switchTenant } from '../test-utils/visit-stamp-switch-fixture.js';

/*
 * 旧カードから分けて移している途中（引継の操作が pending）に、旧カードと新カードへ書く操作が割り込んだ時の動き。
 * 途中は書かずに「引継を処理中」で止め、移し終わった後に1回だけ反映する。
 */
let fx: SwitchFixture;
let card: string;

beforeEach(async () => {
  fx = await createSwitchFixture();
  fx.friend('friend');
  fx.f.raw.exec(`UPDATE line_accounts SET liff_id='liff-shop',login_channel_id='login-shop';
    INSERT INTO rt_organizations(id,account_id,name) VALUES('org','shop','試験');
    INSERT INTO rt_stores(id,organization_id,name,code,line_account_id) VALUES('store','org','試験','STORE','shop');
    INSERT INTO rt_reservations(id,store_id,source,customer_name,guest_count,starts_at,ends_at,status,line_uid) VALUES
    ('visit-1','store','walk_in','試験',1,datetime('now'),datetime('now','+1 hour'),'visited','U-friend');`);
  card = await fx.legacyCard('来店カード', slotSettings(5, { firstVisitBonus: 0 }));
});
afterEach(() => fx.f.raw.close());

const setVisit = async (status: 'visited' | 'confirmed') => {
  fx.f.raw.prepare('UPDATE rt_reservations SET status=?,customer_version=customer_version+1 WHERE id=?').run(status, 'visit-1');
  await reconcileStampVisit(fx.f.db, 'restaurant', 'visit-1');
};
const pendingTransfers = () => (fx.f.raw.prepare("SELECT COUNT(*) n FROM visit_stamp_award_operations WHERE status='pending' AND parent_operation_id IS NULL AND operation_key LIKE '@legacy-transfer:%'").get() as { n: number }).n;
/** 新カードに載った数の合計（閉じたカードも含む。使っても残る決まりなので特典を使っても減らない）。 */
const issuedTotal = () => (fx.f.raw.prepare('SELECT COALESCE(SUM(progress),0) n FROM visit_stamp_issued_cards').get() as { n: number }).n;
const pendingCode = async (work: Promise<unknown>) => {
  try { await work; return 'done'; } catch (e) { if (e instanceof StampError && e.code === 'operation_pending') return 'pending'; throw e; }
};
/** 同じ組（版が変わっても同じ series）の今のカードに載っている数。 */
const openProgress = (series: string) => (fx.f.raw.prepare("SELECT i.progress FROM visit_stamp_issued_cards i JOIN visit_stamp_cards c ON c.id=i.card_id WHERE COALESCE(c.series_id,c.id)=? AND i.status IN('open','full')").get(series) as { progress: number } | undefined)?.progress;
/** お客さまの画面を開き直す（開くたびに引継を進める）。終わるまで繰り返す。 */
async function touchUntilDone() {
  for (let i = 0; i < 40; i++) {
    if (await pendingCode(stampWallet(fx.f.db, card, 'friend', 'shop', undefined, true)) === 'done' && !pendingTransfers()) return i;
  }
  throw new Error('引継が終わらない');
}
/** 1マスのカードだけを有効にする（同じ店の別のカードに来店が付かないようにする）。 */
async function oneSlotCard() {
  fx.f.raw.prepare('UPDATE visit_stamp_cards SET active=0 WHERE id=?').run(card);
  return fx.legacyCard('1マスのカード', slotSettings(1, { firstVisitBonus: 0 }));
}
/** 旧カードに残りを置いて切り替え、最初の接触で引継を途中まで進める（1回の接触では移し終わらない量で使う）。 */
async function switchedMidTransfer() {
  await fx.upgrade();
  await pendingCode(stampWallet(fx.f.db, card, 'friend', 'shop', undefined, true));
  expect(pendingTransfers()).toBe(1);
}

describe('分けて移している途中の自動の来店の取消・再確認', () => {
  it('1,000個＋来店1個の人の来店が途中で取り消されても、移し終わった後に1回だけ引かれ、再確認で1回だけ戻る', async () => {
    card = await oneSlotCard();
    await fx.grant(card, 'friend', 1000);
    await reconcileStampVisit(fx.f.db, 'restaurant', 'visit-1');
    await switchedMidTransfer();
    // 途中は旧カードに書かず、列に残して次の回へ回す。
    expect(await pendingCode(setVisit('confirmed'))).toBe('pending');
    expect(fx.f.raw.prepare("SELECT COUNT(*) n FROM visit_stamp_entries WHERE kind='reverse'").get()).toEqual({ n: 0 });
    await touchUntilDone();
    await reconcileStampVisit(fx.f.db, 'restaurant', 'visit-1');
    expect(issuedTotal()).toBe(1000);
    await reconcileStampVisit(fx.f.db, 'restaurant', 'visit-1');
    expect(issuedTotal()).toBe(1000);
    await setVisit('visited');
    expect(issuedTotal()).toBe(1001);
    await reconcileStampVisit(fx.f.db, 'restaurant', 'visit-1');
    expect(issuedTotal()).toBe(1001);
  });

  it('閉じた時点で取消済みの来店が途中で再確認されても、移し終わった後に1回だけ戻り、消えない', async () => {
    card = await oneSlotCard();
    await fx.grant(card, 'friend', 1000);
    await reconcileStampVisit(fx.f.db, 'restaurant', 'visit-1');
    await setVisit('confirmed');
    await switchedMidTransfer();
    expect(await pendingCode(setVisit('visited'))).toBe('pending');
    expect(fx.f.raw.prepare("SELECT COUNT(*) n FROM visit_stamp_entries WHERE kind='restore'").get()).toEqual({ n: 0 });
    await touchUntilDone();
    await reconcileStampVisit(fx.f.db, 'restaurant', 'visit-1');
    expect(issuedTotal()).toBe(1001);
    await reconcileStampVisit(fx.f.db, 'restaurant', 'visit-1');
    expect(issuedTotal()).toBe(1001);
  });
  it('お客さまが画面を開かなくても、自動処理が来るたびに引継が進み、移し終わった後に取消が1回だけ反映される', async () => {
    card = await oneSlotCard();
    await fx.grant(card, 'friend', 1000);
    await reconcileStampVisit(fx.f.db, 'restaurant', 'visit-1');
    await switchedMidTransfer();
    fx.f.raw.prepare("UPDATE rt_reservations SET status='confirmed',customer_version=customer_version+1 WHERE id='visit-1'").run();
    const applied = () => (fx.f.raw.prepare("SELECT applied_delta FROM visit_stamp_award_operations WHERE operation_key LIKE '@legacy-transfer:%'").get() as { applied_delta: number }).applied_delta;
    let runs = 0;
    while (pendingTransfers() && runs < 20) {
      const before = applied();
      expect(await pendingCode(reconcileStampVisit(fx.f.db, 'restaurant', 'visit-1'))).toBe('pending');
      expect(applied()).toBeGreaterThan(before);
      runs += 1;
    }
    expect(pendingTransfers()).toBe(0);
    await reconcileStampVisit(fx.f.db, 'restaurant', 'visit-1');
    await reconcileStampVisit(fx.f.db, 'restaurant', 'visit-1');
    expect(issuedTotal()).toBe(1000);
  });
});

describe('引継の後ろに並んだ普通の押印で上の種類へ上がる', () => {
  /** 1マスで100回ずつ上がる種類を3つ重ね、4つ目（受付ボーナス3個）に上がるのは301個目。1回の接触では移し終わらない。 */
  async function chain() {
    const top = await fx.legacyCard('上の種類', slotSettings(5, { receiptBonus: 3 }));
    let next = top;
    for (const name of ['3段目', '2段目', '1段目']) next = await fx.legacyCard(name, slotSettings(1, { completion: 'next_card', nextCardId: next, upgradeAfterGoals: 100 }));
    card = next;
    return top;
  }

  it('299個の人に2個押すと、2個目で上の種類へ上がり、受付ボーナス3個が付く', async () => {
    const top = await chain();
    await fx.grant(card, 'friend', 299);
    await fx.upgrade();
    expect(await pendingCode(fx.grant(card, 'friend', 2, 'after-transfer'))).toBe('pending');
    await touchUntilDone();
    expect(openProgress(top)).toBe(4);
    expect(fx.f.raw.prepare("SELECT COUNT(*) n FROM visit_stamp_award_operations WHERE operation_key LIKE '@receipt-bonus:%' AND total_delta=3").get()).toEqual({ n: 1 });
  });

  it('引継だけで上の種類へ上がった時は、受付ボーナスを付けない（302個）', async () => {
    const top = await chain();
    await fx.grant(card, 'friend', 302);
    await fx.upgrade();
    await touchUntilDone();
    expect(openProgress(top)).toBe(2);
    expect(fx.f.raw.prepare("SELECT COUNT(*) n FROM visit_stamp_award_operations WHERE operation_key LIKE '@receipt-bonus:%' AND total_delta>0").get()).toEqual({ n: 0 });
  });
});

describe('移している途中に旧カード・新カードへ書く口', () => {
  /** 書く表の中身を丸ごと写す。途中で断った操作が1行も残さないことを見る。 */
  const snapshot = () => ['visit_stamp_entries', 'visit_stamp_issue_allocations', 'visit_stamp_redemptions', 'visit_stamp_wallets', 'visit_stamp_issued_cards', 'visit_stamp_series_members', 'visit_stamp_paper_requests']
    .map(table => fx.f.raw.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all());
  const entryId = (key: string) => (fx.f.raw.prepare('SELECT id FROM visit_stamp_entries WHERE idempotency_key=?').get(key) as { id: string }).id;
  const fullIssue = () => (fx.f.raw.prepare('SELECT id FROM visit_stamp_issued_cards WHERE progress>=5 ORDER BY ordinal LIMIT 1').get() as { id: string }).id;
  const token = (url: string) => new URL(url).searchParams.get('token')!;

  it('手での取消・戻し・特典・紙のカードの承認・失効・旧方式の特典の訂正は、途中では書かずに処理中で断り、移し終わった後は通る', async () => {
    // 1回の接触では移し終わらない量にする。
    await fx.grant(card, 'friend', 10000);
    await fx.grant(card, 'friend', 2, 'manual-before');
    await fx.grant(card, 'friend', 3, 'manual-reversed');
    await reverseStampEntry(fx.f.db, entryId('manual-reversed'), switchTenant, 'staff', '打ち間違い');
    const paper = await requestPaperStamps(fx.f.db, card, 'friend', 'shop', 'https://example.test/photo.jpg', 2);
    await switchedMidTransfer();
    const inverse = (fx.f.raw.prepare('SELECT id FROM visit_stamp_entries WHERE original_id=?').get(entryId('manual-reversed')) as { id: string }).id;
    const writes: Array<[string, () => Promise<unknown>]> = [
      ['手での取消', () => reverseStampEntry(fx.f.db, entryId('manual-before'), switchTenant, 'staff', '取消')],
      ['手での戻し', () => restoreMilestoneEntry(fx.f.db, inverse)],
      ['特典を見せる', () => offerStampReward(fx.f.db, card, 'friend', 'shop', 'five', 'offer-mid', fullIssue())],
      ['失効', () => revokeStampWallet(fx.f.db, { cardId: card, friendId: 'friend', accountId: 'shop', actorId: 'staff', requestId: 'revoke-mid', issuedCardId: fullIssue() })],
      ['旧方式の特典の訂正', () => useLegacyStampCorrection(fx.f.db, { cardId: card, friendId: 'friend', accountId: 'shop', actorId: 'staff', pin: '1234', rewardId: 'five', requestId: 'legacy-use-mid', reason: '旧方式' })],
      ['店の画面で読む', () => inspectStampWallet(fx.f.db, card, 'friend', 'shop')],
    ];
    for (const [name, write] of writes) {
      const before = snapshot();
      await expect(write(), name).rejects.toMatchObject({ status: 409, code: 'operation_pending' });
      expect(snapshot(), name).toEqual(before);
    }
    // 紙のカードの承認は先に財布を読んで引継を進めるので、引継の分は進んでよい。承認そのものは書かない。
    await expect(applyPaperStamps(fx.f.db, paper.id, switchTenant, 'staff', true, '確認')).rejects.toMatchObject({ status: 409, code: 'operation_pending' });
    expect(fx.f.raw.prepare('SELECT status FROM visit_stamp_paper_requests WHERE id=?').get(paper.id)).toEqual({ status: 'pending' });
    expect(fx.f.raw.prepare("SELECT COUNT(*) n FROM visit_stamp_entries WHERE kind='paper'").get()).toEqual({ n: 0 });
    expect(pendingTransfers()).toBe(1);
    await touchUntilDone();
    const total = issuedTotal();
    await reverseStampEntry(fx.f.db, entryId('manual-before'), switchTenant, 'staff', '取消');
    expect(issuedTotal()).toBe(total - 2);
    await restoreMilestoneEntry(fx.f.db, inverse);
    expect(issuedTotal()).toBe(total + 1);
    await applyPaperStamps(fx.f.db, paper.id, switchTenant, 'staff', true, '確認');
    expect(issuedTotal()).toBe(total + 3);
    await expect(inspectStampWallet(fx.f.db, card, 'friend', 'shop')).resolves.toBeTruthy();
  });

  it('QR の押印は途中なら書かずに処理中で断り、QR は使えるまま残って、移し終わった後に1回だけ載る', async () => {
    // 今日の予約があると予約を選ぶ画面になるので、予約のない人で確かめる。
    fx.f.raw.exec("UPDATE rt_reservations SET status='cancelled'");
    await fx.grant(card, 'friend', 10000);
    await switchedMidTransfer();
    const qr = await issueStampQr(fx.f.db, card, 'shop', 'staff', 'staff', { requestId: 'qr-mid', sessionId: 'session', count: 1 });
    const before = snapshot();
    await expect(redeemStampQr(fx.f.db, 'shop', 'friend', token(qr.url), 'qr-redeem-mid')).rejects.toMatchObject({ status: 409, code: 'operation_pending' });
    expect(fx.f.raw.prepare("SELECT status FROM visit_stamp_qr_codes WHERE status='active'").all()).toHaveLength(1);
    expect(fx.f.raw.prepare("SELECT COUNT(*) n FROM visit_stamp_entries WHERE idempotency_key LIKE 'qr:%'").get()).toEqual({ n: 0 });
    expect(snapshot()[0]).toEqual(before[0]);
    await touchUntilDone();
    await redeemStampQr(fx.f.db, 'shop', 'friend', token(qr.url), 'qr-redeem-mid');
    await redeemStampQr(fx.f.db, 'shop', 'friend', token(qr.url), 'qr-redeem-mid');
    expect(issuedTotal()).toBe(10001);
    expect(fx.f.raw.prepare("SELECT COUNT(*) n FROM visit_stamp_entries WHERE idempotency_key LIKE 'qr:%'").get()).toEqual({ n: 1 });
  });

  it('旧カードの期限切れの処理は、途中では何も書かない', async () => {
    await fx.grant(card, 'friend', 2000);
    await switchedMidTransfer();
    fx.f.raw.prepare("UPDATE visit_stamp_wallets SET expires_at='2000-01-01T00:00:00.000Z' WHERE card_id=?").run(card);
    const before = snapshot();
    expect(await closeExpiredLegacyStamp(fx.f.db, card, 'friend', 'shop')).toBe(false);
    expect(snapshot()).toEqual(before);
  });

  it('友だちの削除は途中でも止めずに通り、引継の操作を待たせたまま残さない', async () => {
    await fx.grant(card, 'friend', 2000);
    await switchedMidTransfer();
    await deleteCustomerData({ DB: fx.f.db }, { kind: 'friend_data', id: 'friend', friendId: 'friend', accountId: 'shop', lineUserId: 'U-friend' }, 'staff');
    expect(fx.f.raw.prepare("SELECT COUNT(*) n FROM visit_stamp_award_operations WHERE status='pending'").get()).toEqual({ n: 0 });
    expect(fx.f.raw.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
  });

  it('お客さまの画面は、途中なら数を返さずに処理中で返し、開くたびに前へ進む', async () => {
    await fx.grant(card, 'friend', 10000);
    await switchedMidTransfer();
    const applied = () => (fx.f.raw.prepare("SELECT applied_delta FROM visit_stamp_award_operations WHERE operation_key LIKE '@legacy-transfer:%'").get() as { applied_delta: number }).applied_delta;
    const before = applied();
    await expect(stampWallet(fx.f.db, card, 'friend', 'shop', undefined, true)).rejects.toMatchObject({ status: 409, code: 'operation_pending' });
    expect(applied()).toBeGreaterThan(before);
  });

  it('［続ける］は1回で1回の接触と同じ量を進め、押すたびに前へ進んで終わる', async () => {
    await fx.grant(card, 'friend', 10000);
    await switchedMidTransfer();
    const root = () => fx.f.raw.prepare("SELECT id,status,applied_delta FROM visit_stamp_award_operations WHERE operation_key LIKE '@legacy-transfer:%'").get() as { id: string; status: string; applied_delta: number };
    const op = fx.f.raw.prepare("SELECT * FROM visit_stamp_award_operations WHERE operation_key LIKE '@legacy-transfer:%'").get() as AwardOperation;
    await applyAwardChunk(fx.f.db, op);
    const onePage = root().applied_delta - op.applied_delta;
    const first = root();
    const view = await stampOwnedOperation(fx.f.db, card, 'friend', 'shop', first.id, true);
    expect(root().applied_delta - first.applied_delta).toBeGreaterThanOrEqual(onePage * (LEGACY_TRANSFER_PAGES_PER_TOUCH - 1));
    expect(view).toMatchObject({ id: first.id, status: 'pending' });
    for (let i = 0; i < 20 && root().status === 'pending'; i++) {
      const before = root().applied_delta;
      await stampOwnedOperation(fx.f.db, card, 'friend', 'shop', first.id, true);
      expect(root().applied_delta > before || root().status === 'completed').toBe(true);
    }
    expect(root().status).toBe('completed');
    expect(issuedTotal()).toBe(10000);
  });
});
