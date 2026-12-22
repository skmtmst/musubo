import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {reviewFixture} from './review-fixture.js';
let f:ReturnType<typeof reviewFixture>;
beforeEach(()=>{f=reviewFixture();});afterEach(()=>{f.raw.close();vi.unstubAllGlobals();vi.restoreAllMocks();});
it.each([0,-1,1.5,49,100_000_000,Number.MAX_SAFE_INTEGER])('H1/M3 checkoutは許容範囲外の円額を外へ送らない %s',async amount=>{
 f.raw.exec("UPDATE bookings SET status='confirmed'; PRAGMA ignore_check_constraints=ON");f.payment('unpaid',amount);f.raw.exec('PRAGMA ignore_check_constraints=OFF');f.mock(()=>f.session());
 expect((await f.call('/payments/p/checkout',{expectedVersion:1})).status).toBe(409);expect(fetch).not.toHaveBeenCalled();
});
it.each([49,100_000_000,Number.MAX_SAFE_INTEGER])('H1 chargeは上限・下限を送信前に拒否 %s',async amount=>{
 f.raw.prepare('UPDATE booking_charges SET amount=?').run(amount);
 expect((await f.charge()).status).toBe(409);expect(fetch).not.toHaveBeenCalled();
});
it.each([0,-1,1.5,100_000_000])('H1 refundも保存済みの範囲外金額を送らない %s',async amount=>{
 await f.charge();f.raw.exec('PRAGMA ignore_check_constraints=ON');
 f.raw.prepare('UPDATE booking_charges SET amount=?').run(amount);f.raw.prepare("UPDATE booking_stripe_test_operations SET amount=? WHERE kind='charge'").run(amount);f.raw.exec('PRAGMA ignore_check_constraints=OFF');vi.mocked(fetch).mockClear();
 expect((await f.call('/charges/c/refund',{expectedVersion:f.version(),reason:'試験',confirmed:true,confirmedIrreversible:true},'refund')).status).toBe(409);expect(fetch).not.toHaveBeenCalled();
});
it('H1 許容上限と最小額は正確な整数で送信する',async()=>{
 f.raw.prepare('UPDATE booking_charges SET amount=?').run(99_999_999);
 expect((await f.charge()).status).toBe(200);expect(new URLSearchParams(String(vi.mocked(fetch).mock.calls[0][1]?.body)).get('amount')).toBe('99999999');
});
it('H1 DB自体も外部操作の上限を拒否する',async()=>{
 await f.charge();expect(()=>f.raw.exec("UPDATE booking_stripe_test_operations SET amount=100000000")).toThrow();
});
