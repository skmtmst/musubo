import { afterEach, beforeEach, expect, it } from 'vitest';
import { createLotWorld, EXPIRED, type LotWorld } from './mileage-lot-fixture.js';
let w: LotWorld;
beforeEach(() => { w = createLotWorld(); });
afterEach(() => w.sqlite.close());
it('取消の引き直しは失効した山を使わず、返却でも使える残高を保つ', async () => {
 const expired = await w.grant(100, 1, EXPIRED);
 const a = await w.grant(100, 2);
 await w.grant(100, 3);
 const r = await w.redeem(60);
 await w.revoke(a.id);
 expect(await w.display()).toBe(40);
 expect(w.lot(expired.id).remaining).toBe(100);
 await w.refund(r);
 expect(await w.display()).toBe(100);
});
it('友だちからの付与と確定待ちの付与も本人を台帳に刻む', async () => {
 const a = await w.grantTo('fa-1', 150, 1);
 const p = await w.pendingFor('fa-1', 50);
 for (const id of [a.id, p.id]) expect(w.sqlite.prepare('SELECT beneficiary_user_id FROM mileage_ledger WHERE id = ?').get(id)).toEqual({beneficiary_user_id:'user-1'});
 w.sqlite.prepare("UPDATE friends SET user_id = NULL WHERE id = 'fa-1'").run();
 expect(await w.display()).toBe(0);
});
it('失効分しか残らない取消は残高不足として断る', async () => {
 await w.grant(100, 1, EXPIRED);
 const a = await w.grant(80, 2);
 await w.redeem(60);
 await expect(w.revoke(a.id)).rejects.toMatchObject({status:409});
});

it('失効済み付与そのものの取消は未消費分を二重に差し引かない', async () => {
 const expired = await w.grant(100, 1, EXPIRED);
 await w.grant(50, 2);
 const result = await w.revoke(expired.id);
 expect(await w.display()).toBe(50);
 expect(w.sqlite.prepare("SELECT json_extract(metadata, '$.balanceBefore') AS before, json_extract(metadata, '$.balanceAfter') AS after FROM mileage_ledger WHERE id = ?").get(result.reversalEntryId)).toEqual({before:50,after:50});
});
it('統合の不足分は失効山では埋めず次の有効付与で埋める', async () => {
 const a = await w.grantTo('fa-2',100,1);
 await w.redeemAs('fa-2',100);
 await w.cancelByRule(a);
 const expired = await w.grant(100,2,EXPIRED);
 await w.link('fa-2','user-1');
 expect(w.uncovered()).toBe(100);
 expect(w.lot(expired.id).remaining).toBe(100);
 await w.grant(150,3);
 expect(await w.display()).toBe(50);
});
it('一部消費後に失効した付与を取消すると消費済み分だけ減り、返却で戻る', async () => {
 const a = await w.grant(100,1);
 const r = await w.redeem(60);
 await w.grant(100,2);
 w.sqlite.prepare('UPDATE mileage_grant_lots SET expires_at = ? WHERE ledger_entry_id = ?').run(EXPIRED,a.id);
 expect(await w.display()).toBe(100);
 await w.revoke(a.id);
 expect(await w.display()).toBe(40);
 await w.refund(r);
 expect(await w.display()).toBe(100);
});
