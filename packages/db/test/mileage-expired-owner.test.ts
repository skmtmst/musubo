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
