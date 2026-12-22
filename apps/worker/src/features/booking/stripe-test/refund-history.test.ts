import {afterEach,beforeEach,expect,it} from 'vitest';
import {gapFixture,seedGapBooking} from '../../../test-utils/gap1.js';
import {refundHistory} from '../booking-payment-refunds.js';
let f:ReturnType<typeof gapFixture>;
beforeEach(()=>{f=gapFixture();seedGapBooking(f);
 f.raw.exec(`INSERT INTO booking_payments(id,line_account_id,booking_id,amount,currency,status,provider,idempotency_key,created_at,updated_at,refunded_amount)
 VALUES('p','a','bk',8400,'JPY','refunded','stripe_test_connect','payment','2026-12-21','2026-12-21',8400);`);
});
afterEach(()=>f.raw.close());
it.each([true,false])('履歴は外部参照のあるStripe試験と模擬を区別する: %s',async external=>{
 f.raw.prepare(`INSERT INTO booking_payment_refunds(id,payment_id,line_account_id,idempotency_key,amount,reason,actor_id,actor_label,notification_status,created_at,provider_refund_id,connected_account)
 VALUES('r','p','a','refund',8400,'試験','o','管理者','not_requested','2026-12-21',?,?)`)
 .run(external?'re_fixture':null,external?'acct_fixture':null);
 const [row]=await refundHistory(f.db,'a','p');
 expect(row.simulation).toBe(!external);expect(row.sent).toBe(false);
 if(external)expect(row).toMatchObject({testMode:true,providerRefundId:'re_fixture'});
 else expect(row).not.toHaveProperty('providerRefundId');
});
