import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {upsertFriend,type BookingPaymentRecord} from '@line-crm/db';
import {createTestD1,type SqliteD1} from '../test-utils/d1-sqlite.js';
import {seedAssignmentFixture} from '../test-utils/assignment-fixture.js';
import {deleteCustomerData} from './customer-data-deletion.js';
import {simulatePaymentRefund} from '../features/booking/booking-payment-refunds.js';
import {reconcileLateBookingPayment} from '../features/booking/booking-late-payment.js';
import {paidBookingPaymentStatements} from '../features/booking/booking-payment-recovery.js';
let item:SqliteD1;
beforeEach(()=>{item=createTestD1({foreignKeys:true});seedAssignmentFixture(item);vi.stubGlobal('fetch',vi.fn(()=>{throw new Error('external request forbidden')}))});
afterEach(()=>{vi.unstubAllGlobals();item.raw.close()});
async function redactedPayment(status='paid'){
 const friend=await upsertFriend(item.db,{lineAccountId:'a',lineUserId:'U_refund',displayName:'private-name'});
 item.raw.prepare(`INSERT INTO bookings(id,line_account_id,friend_id,staff_id,menu_id,starts_at,ends_at,block_ends_at,status,price_at_booking,requested_at)
  VALUES ('booking','a',?,'s1','m','2030-01-01','2030-01-02','2030-01-02','cancelled',1000,'2026-01-01')`).run(friend.id);
 item.raw.prepare(`INSERT INTO booking_payments(id,booking_id,line_account_id,amount,status,provider,provider_payment_id,idempotency_key,created_at,updated_at,receipt_url)
  VALUES ('p','booking','a',1000,?,'stripe','pi_live_synthetic','payment','2026-01-01','2026-01-01','https://example.test/private')`).run(status);
 await deleteCustomerData({DB:item.db},{kind:'friend_data',id:friend.id,friendId:friend.id,accountId:'a',lineUserId:friend.line_user_id},'owner');
 return item.raw.prepare("SELECT * FROM booking_payments WHERE id='p'").get() as BookingPaymentRecord;
}
const audit=()=>item.raw.prepare("SELECT action,detail_json FROM operation_audit WHERE id='refund-review:p'").get() as {action:string;detail_json:string};
it('実匿名化後の実返金不能を409と永続的な要対応にし、送金成功にしない',async()=>{
 const payment=await redactedPayment();
 expect(payment.booking_id).toBeNull();expect(payment.receipt_url).toBeNull();
 for(let n=0;n<2;n++)await expect(simulatePaymentRefund(item.db,payment,{reason:'削除済み',notifyLine:false,idempotencyKey:'request'},{id:'owner',name:'Synthetic'}))
  .rejects.toMatchObject({status:409,code:'customer_refund_review_required'});
 expect(audit().action).toBe('refund_review_required');
 expect(JSON.parse(audit().detail_json)).toMatchObject({status:'requires_review',code:'customer_redacted_refund_review_required'});
 expect(JSON.stringify(audit())).not.toMatch(/U_refund|private-name|https:/);
 expect(item.raw.prepare("SELECT status,refunded_amount,action_reason FROM booking_payments WHERE id='p'").get())
  .toEqual({status:'paid',refunded_amount:0,action_reason:'要対応：匿名化後の返金を確認してください'});
 expect(item.raw.prepare('SELECT count(*) n FROM booking_payment_refunds').get()).toEqual({n:0});
 expect(fetch).not.toHaveBeenCalled();
});
it('予約が消えた後の遅い入金確認も黙って戻らず要対応を残す',async()=>{
 await redactedPayment();
 await reconcileLateBookingPayment(item.db,'p',new Date());
 expect(audit().action).toBe('refund_review_required');expect(fetch).not.toHaveBeenCalled();
});
it('匿名化後に届いた入金は金額の事実を保存し、予約や返金を復活させず要対応にする',async()=>{
 const payment=await redactedPayment('pending');
 await item.db.batch(paidBookingPaymentStatements(item.db,payment,new Date().toISOString(),true));
 expect(item.raw.prepare("SELECT status,refunded_amount FROM booking_payments WHERE id='p'").get()).toEqual({status:'paid',refunded_amount:0});
 expect(audit().action).toBe('refund_review_required');
 expect(item.raw.prepare('SELECT count(*) n FROM bookings').get()).toEqual({n:0});
 expect(fetch).not.toHaveBeenCalled();
});

it('模擬返金のDB確定に失敗しても返金成功を作らず要対応を残す',async()=>{
 const payment=await redactedPayment();
 item.raw.exec("UPDATE booking_payments SET provider_payment_id='pi_test_synthetic' WHERE id='p'; CREATE TRIGGER refund_crash BEFORE UPDATE OF refunded_amount ON booking_payments BEGIN SELECT RAISE(ABORT,'synthetic-failure'); END");
 const live=item.raw.prepare("SELECT * FROM booking_payments WHERE id='p'").get() as BookingPaymentRecord;
 await expect(simulatePaymentRefund(item.db,live,{reason:'削除済み',notifyLine:false,idempotencyKey:'db-failure'},{id:'owner',name:'Synthetic'})).rejects.toMatchObject({code:'customer_refund_review_required'});
 expect(audit().action).toBe('refund_review_required');
 expect(item.raw.prepare("SELECT refunded_amount FROM booking_payments WHERE id='p'").get()).toEqual({refunded_amount:0});
 expect(item.raw.prepare('SELECT count(*) n FROM booking_payment_refunds').get()).toEqual({n:0});
 expect(fetch).not.toHaveBeenCalled();
});
