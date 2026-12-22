import {expect,it} from 'vitest';
import {paymentAmounts,paymentPolicy,type RestaurantPaymentPolicy} from './policy.js';
import {cancellationQuote} from '../booking/booking-cancellation.js';
const p:RestaurantPaymentPolicy={kind:'percent',value:30,conditions:{minPeople:null,weekdays:null,timeBand:null},cancellation:{enabled:true,version:1,tiers:[{beforeHours:24,percent:0},{beforeHours:0,percent:50}],noShowPercent:100}};
const starts='2027-12-25T10:00:00.000Z';
it.each([49,100000000,NaN,Infinity,8400.5,-50])('不正な円額 %s を拒否',amount=>{
 expect(()=>paymentAmounts(p,amount,starts,2,'Asia/Tokyo')).toThrow('invalid_payment_amount');
});
it('上限と切捨てと残額は円整数で一致',()=>{
 expect(paymentAmounts(p,8401,starts,2,'Asia/Tokyo')).toMatchObject({amountTotal:8401,depositAmount:2520,balanceDue:5881});
 expect(paymentAmounts(p,99999999,starts,2,'Asia/Tokyo').depositAmount).toBe(29999999);
 expect(paymentAmounts({...p,kind:'full',value:100,cancellation:{...p.cancellation,tiers:[{beforeHours:24,percent:0},{beforeHours:0,percent:100}]}},50,starts,2,'Asia/Tokyo').depositAmount).toBe(50);
});
it('取消期限ちょうどまで無料、1ms後から有料',()=>{
 const deadline=Date.parse(starts)-86400000;
 expect(cancellationQuote(p.cancellation,starts,8400,new Date(deadline)).feeNow).toBe(0);
 expect(cancellationQuote(p.cancellation,starts,8400,new Date(deadline+1)).feeNow).toBe(4200);
});
it.each([
 {minPeople:3,weekdays:null,timeBand:null},
 {minPeople:null,weekdays:[0],timeBand:null},
 {minPeople:null,weekdays:null,timeBand:'18:00-19:00'},
])('人数・曜日・時間帯の不一致なら予約金を適用しない',conditions=>{
 expect(()=>paymentAmounts({...p,conditions},8400,starts,2,'Asia/Tokyo')).toThrow('deposit_not_applicable');
});
it('条件はすべて満たす。時間帯の終了ちょうどは対象外',()=>{
 expect(paymentAmounts({...p,conditions:{minPeople:2,weekdays:[6],timeBand:'19:00-21:00'}},8400,starts,2,'Asia/Tokyo').depositAmount).toBe(2520);
});
it.each([0,60,100.5,101,-1])('不正または一部返金になる割合 %s は保存しない',value=>{
 expect(()=>paymentPolicy({...p,value})).toThrow();
});
it('定額予約金はコースが安くなっても一部返金が必要なら止める',()=>{
 const fixed=paymentPolicy({...p,kind:'amount',value:2520});
 expect(()=>paymentAmounts(fixed,4200,starts,1,'Asia/Tokyo')).toThrow('partial_refund_not_approved');
});
