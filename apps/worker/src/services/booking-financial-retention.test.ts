import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {createTestD1} from '../test-utils/d1-sqlite.js';
import {processBookingFinancialRetention} from './booking-financial-retention.js';
import {processBookingAuditRetention} from './booking-audit-retention.js';
let item:ReturnType<typeof createTestD1>;
beforeEach(()=>{
 item=createTestD1({foreignKeys:true});
 item.raw.exec(`INSERT INTO line_accounts(id,name,channel_id,channel_access_token,channel_secret) VALUES ('a','Synthetic','a','fake','fake');
  INSERT INTO booking_payments(id,line_account_id,amount,status,provider,idempotency_key,created_at,updated_at,customer_redacted_at)
   VALUES ('p','a',1000,'paid','stripe','old','1900-01-01','1900-01-01','1900-01-01');
  INSERT INTO booking_payment_refunds(id,payment_id,line_account_id,idempotency_key,amount,reason,actor_id,actor_label,notification_status,created_at)
   VALUES ('r','p','a','refund',100,'削除済み','system','削除済み','not_requested','1900-01-01');
  INSERT INTO booking_audit_logs(id,line_account_id,action,actor_type,occurred_at,customer_redacted_at)
   VALUES ('audit','a','created','system','1900-01-01','1900-01-01');`);
});
afterEach(()=>{vi.restoreAllMocks();item.raw.close()});
it.each([null,false,true,'invalid'])('設定=%sでも未承認の会計・監査自動削除を実行しない',async setting=>{
 if(setting!==null)item.raw.prepare('INSERT INTO account_settings(line_account_id,key,value) VALUES (?,?,?)')
  .run('a','security.personalDataRetention.v1',setting==='invalid'?'invalid':JSON.stringify({version:1,data:{enabled:setting,hold:false,responseDays:1,blockedFriendDays:1}}));
 const snapshot=()=>['booking_payments','booking_payment_refunds','booking_audit_logs'].map(t=>item.raw.prepare(`SELECT * FROM ${t}`).all());
 const before=snapshot(),prepare=vi.spyOn(item.db,'prepare'),batch=vi.spyOn(item.db,'batch');
 for(const fn of [processBookingFinancialRetention,processBookingAuditRetention])
  expect(await fn(item.db,new Date('2200-01-01'))).toEqual({deleted:0,failed:0,disabledReason:'retention_policy_undecided'});
 expect(prepare).not.toHaveBeenCalled();expect(batch).not.toHaveBeenCalled();expect(snapshot()).toEqual(before);
});
