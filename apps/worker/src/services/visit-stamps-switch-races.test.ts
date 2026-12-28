import {stampReadScope} from './visit-stamp-read-scope.js';
import {currentStampIssueContext} from './visit-stamp-issues.js';
import {acceptStampAward} from './visit-stamp-awards.js';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createSwitchFixture, switchSettings, switchTenant, type SwitchFixture } from '../test-utils/visit-stamp-switch-fixture.js';
import { grantStamps, offerStampReward, saveStampCard, stampWallet, switchStampProgramToMilestone, useStampReward } from './visit-stamps.js';

let fx: SwitchFixture;
beforeEach(async () => { fx = await createSwitchFixture(); });
afterEach(() => { fx.f.raw.close(); });

/** 決まった文を含む最初の batch の直前に、別の操作を割り込ませる。 */
function beforeBatchWith(sqlPart: string, action: () => Promise<unknown>) {
  const original = fx.f.db.batch.bind(fx.f.db);
  const prepare = fx.f.db.prepare.bind(fx.f.db);
  const known = new WeakMap<object, string>();
  let fired = false;
  (fx.f.db as { prepare: D1Database['prepare'] }).prepare = ((sql: string) => {
    const statement = prepare(sql);
    const bind = statement.bind.bind(statement);
    statement.bind = (...args: unknown[]) => { const bound = bind(...args); known.set(bound, sql); return bound; };
    known.set(statement, sql);
    return statement;
  }) as D1Database['prepare'];
  (fx.f.db as { batch: D1Database['batch'] }).batch = (async statements => {
    if (!fired && statements.some(s => known.get(s)?.includes(sqlPart))) {
      fired = true;
      (fx.f.db as { batch: D1Database['batch'] }).batch = original;
      await action();
    }
    return original(statements);
  }) as D1Database['batch'];
  return () => fired;
}
const entryCount = (key: string) => (fx.f.raw.prepare('SELECT COUNT(*) n FROM visit_stamp_entries WHERE idempotency_key=?').get(key) as { n: number }).n;

describe('押印と組の切り替えが重なった時', () => {
  it('決まりが変わったことを見分け、読み直して新ルールで1回だけ押す', async () => {
    fx.friend('visitor');
    const card = await fx.legacyCard('旧カード', switchSettings);
    await fx.grant(card, 'visitor', 23);
    const fired = beforeBatchWith('INSERT OR IGNORE INTO visit_stamp_entries', () => fx.upgrade());
    const wallet = await fx.grant(card, 'visitor', 4, 'visit-during-switch');
    expect(fired()).toBe(true);
    expect(wallet).toMatchObject({ rewardRule: 'milestone', progress: 7 });
    expect(entryCount('visit-during-switch')).toBe(1);
    expect((await fx.grant(card, 'visitor', 4, 'visit-during-switch')).progress).toBe(7);
  });

  it('切り替えではなくカードが止められた時は、止まっていることを伝える', async () => {
    fx.friend('visitor');
    const card = await fx.legacyCard('旧カード', switchSettings);
    await fx.grant(card, 'visitor', 3);
    beforeBatchWith('INSERT OR IGNORE INTO visit_stamp_entries', () => {
      const version = (fx.f.raw.prepare('SELECT version FROM visit_stamp_cards WHERE id=?').get(card) as { version: number }).version;
      return saveStampCard(fx.f.db, switchTenant, { name: '旧カード', active: false, accountIds: ['shop'], expectedVersion: version, settings: switchSettings }, card);
    });
    await expect(fx.grant(card, 'visitor', 1, 'visit-while-stopping')).rejects.toMatchObject({ status: 409, message: 'カードは停止中です' });
    expect(entryCount('visit-while-stopping')).toBe(0);
  });

  it('切り替えではなく設定が保存し直された時は、もう一度押すよう伝える', async () => {
    fx.friend('visitor');
    const card = await fx.legacyCard('旧カード', switchSettings);
    await fx.grant(card, 'visitor', 3);
    beforeBatchWith('INSERT OR IGNORE INTO visit_stamp_entries', () => {
      const version = (fx.f.raw.prepare('SELECT version FROM visit_stamp_cards WHERE id=?').get(card) as { version: number }).version;
      return saveStampCard(fx.f.db, switchTenant, { name: '名前を変えた', active: true, accountIds: ['shop'], expectedVersion: version, settings: switchSettings }, card);
    });
    await expect(fx.grant(card, 'visitor', 1, 'visit-while-saving')).rejects.toMatchObject({ status: 409, message: 'カードの設定が保存し直されました。もう一度押してください' });
    expect(entryCount('visit-while-saving')).toBe(0);
  });
});

describe('組の切り替えの照合', () => {
  it('前検査の後に旧カードが保存し直されたら、切り替えずに保存した内容を残す', async () => {
    fx.friend('holder');
    const card = await fx.legacyCard('旧カード', switchSettings);
    await fx.grant(card, 'holder', 5);
    beforeBatchWith("VALUES(?,?,?,?,?,?,?,'milestone',?,1)", async () => {
      fx.f.raw.prepare("UPDATE visit_stamp_cards SET name='割り込みの保存',version=version+1 WHERE id=?").run(card);
    });
    await expect(switchStampProgramToMilestone(fx.f.db, card)).rejects.toMatchObject({ status: 409 });
    expect(fx.currentRules()).toEqual([{ name: '割り込みの保存', reward_rule: 'balance' }]);
    expect(fx.f.raw.prepare('SELECT COUNT(*) n FROM visit_stamp_series_members').get()).toEqual({ n: 0 });
  });

  it('前検査の後に店舗の割り当てが変わったら、切り替えない', async () => {
    fx.f.raw.prepare("INSERT INTO line_accounts(id,name,channel_id,channel_secret,channel_access_token,tenant_id) VALUES('shop2','2号店','fixture2','fixture','fixture',?)").run(switchTenant);
    const card = await fx.legacyCard('旧カード', switchSettings);
    beforeBatchWith("VALUES(?,?,?,?,?,?,?,'milestone',?,1)", async () => {
      fx.f.raw.prepare("INSERT INTO visit_stamp_card_accounts(card_id,line_account_id) VALUES(?,'shop2')").run(card);
    });
    await expect(switchStampProgramToMilestone(fx.f.db, card)).rejects.toMatchObject({ status: 409 });
    expect(fx.currentRules()).toEqual([{ name: '旧カード', reward_rule: 'balance' }]);
  });
});

describe('切り替え後に旧ルールの特典を使う道', () => {
  it('見せていた旧ルールの特典を切り替え後に使おうとすると、選び直すよう伝えて減らさない', async () => {
    fx.friend('holder');
    const card = await fx.legacyCard('旧カード', switchSettings);
    await fx.grant(card, 'holder', 25);
    const offer = await offerStampReward(fx.f.db, card, 'holder', 'shop', 'goal', 'old-offer');
    await fx.upgrade();
    await expect(useStampReward(fx.f.db, offer.id, 'holder', 'shop', 'staff', '1234')).rejects.toMatchObject({
      status: 409,
      message: 'カードの決まりが新しくなりました。画面を読み直して特典を選び直してください',
    });
    const wallet = await stampWallet(fx.f.db, card, 'holder', 'shop');
    expect((wallet.previousCards ?? []).reduce((n, c) => n + c.progress, 0) + (wallet.progress ?? 0)).toBe(25);
  });
});

describe('定期の切り替え', () => {
  it('切り替えに失敗し続ける組が先頭に100以上あっても、後ろの組まで進む', async () => {
    for (let i = 0; i < 105; i++) {
      const id = `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`;
      await fx.legacyCard(`止まる組${i}`, switchSettings, id);
      fx.f.raw.prepare("INSERT INTO friends(id,line_user_id,line_account_id,user_id) VALUES(?,?,'shop',?),(?,?,'shop',?)").run(`a${i}`, `U-a${i}`, `user-${i}`, `b${i}`, `U-b${i}`, `user-${i}`);
      fx.f.raw.prepare('INSERT INTO visit_stamp_wallets(card_id,friend_id,balance) VALUES(?,?,1),(?,?,1)').run(id, `a${i}`, id, `b${i}`);
    }
    await fx.legacyCard('後ろの組', switchSettings, 'ffffffff-ffff-4fff-8fff-ffffffffffff');
    for (let run = 0; run < 3; run++) await fx.upgrade();
    expect(fx.currentRules().find(c => c.name === '後ろの組')).toEqual({ name: '後ろの組', reward_rule: 'milestone' });
  });
});

for(const change of ['stop','version'] as const)it(`新ルールの押印中の${change}は409で止め、押印しない`,async()=>{
 fx.friend('visitor');const card=await fx.legacyCard('card',switchSettings);await fx.upgrade();
 await fx.grant(card,'visitor',1,'seed');
 const db=stampReadScope(fx.f.db),ctx=await currentStampIssueContext(db,card,'visitor','shop');
 const fired=beforeBatchWith('INSERT INTO visit_stamp_entries',async()=>{
  fx.f.raw.prepare(change==='stop'?'UPDATE visit_stamp_cards SET active=0 WHERE is_current=1':'UPDATE visit_stamp_cards SET version=version+1 WHERE is_current=1').run();
 });
 await expect(acceptStampAward(db,ctx,{cardId:card,friendId:'visitor',accountId:'shop',count:1,kind:'manual',reason:'test',actorId:'staff',requestId:'interrupted'})).rejects.toMatchObject({status:409});
 expect(fired()).toBe(true);expect(entryCount('interrupted')).toBe(0);
});
it('保持後の別接続の版更新は409から読み直して1回だけ押す',async()=>{
 fx.friend('visitor');const card=await fx.legacyCard('card',switchSettings);await fx.upgrade();await fx.grant(card,'visitor',1,'seed');
 let reads=0;const prepare=fx.f.db.prepare.bind(fx.f.db);
 fx.f.db.prepare=((sql:string)=>{if(sql.includes('SELECT latest.* FROM'))reads++;return prepare(sql);}) as D1Database['prepare'];
 const db=stampReadScope(fx.f.db);await currentStampIssueContext(db,card,'visitor','shop');const before=reads;
 const fired=beforeBatchWith('INSERT INTO visit_stamp_entries',async()=>{fx.f.raw.prepare('UPDATE visit_stamp_cards SET version=version+1 WHERE is_current=1').run();});
 const wallet=await grantStamps(db,{cardId:card,friendId:'visitor',accountId:'shop',count:1,kind:'manual',reason:'retry',actorId:'staff',requestId:'retry-version'});
 expect(fired()).toBe(true);expect(reads).toBeGreaterThan(before);expect(wallet.progress).toBe(2);expect(entryCount('retry-version')).toBe(1);
});
it('保持後に別接続で停止された特典は使用済みにならない',async()=>{
 fx.friend('visitor');const card=await fx.legacyCard('card',switchSettings);await fx.upgrade();
 const wallet=await fx.grant(card,'visitor',8,'seed');
 const offer=await offerStampReward(fx.f.db,card,'visitor','shop','five','offer',wallet.issuedCardId);
 const db=stampReadScope(fx.f.db);await currentStampIssueContext(db,card,'visitor','shop');
 const fired=beforeBatchWith("UPDATE visit_stamp_redemptions SET status='used'",async()=>{fx.f.raw.prepare('UPDATE visit_stamp_cards SET active=0 WHERE is_current=1').run();});
 await expect(useStampReward(db,offer.id,'visitor','shop','staff','1234')).rejects.toMatchObject({status:409});
 expect(fired()).toBe(true);expect(fx.f.raw.prepare('SELECT status FROM visit_stamp_redemptions WHERE id=?').get(offer.id)).toEqual({status:'offered'});
});
