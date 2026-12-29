import { afterEach, beforeEach, expect, it } from 'vitest';
import { monthlyFixture, monthlyContract, monthlyCycle, monthlyNow } from '../test-utils/monthly-ledger.js';
import { processTenantDataPurge } from './tenant-data-purge.js';
import { personalAssignments } from '@line-crm/db';
let f:ReturnType<typeof monthlyFixture>;
beforeEach(async()=>{
  f=monthlyFixture();await monthlyContract(f);
  f.raw.exec("UPDATE booking_monthly_contracts SET customer_id='cus_marker',version=version+1 WHERE id='contract'; UPDATE tenants SET plan_status='canceled',retention_anchor_at='2026-01-01' WHERE id='t'");
});
afterEach(()=>f.raw.close());
function guard(tenant='t',table='booking_monthly_contracts'){
  if(tenant!=='t')f.raw.prepare("INSERT OR IGNORE INTO tenants(id,name,plan_status,retention_anchor_at) VALUES(?,'other','canceled','2026-01-01')").run(tenant);
  if(tenant!=='t')f.raw.prepare("UPDATE tenants SET plan_status='canceled',retention_anchor_at='2026-01-01' WHERE id=?").run(tenant);
  f.raw.prepare('INSERT INTO tenant_purge_guard(tenant_id,table_name) VALUES(?,?)').run(tenant,table);
}
const clear=()=>f.raw.exec(`UPDATE booking_monthly_contracts SET ${personalAssignments('booking_monthly_contracts')} WHERE id='contract'`);
it('同じ会社・表の期限切れguardがある時だけ個人列を空にし、金額・状態・版を変えない',()=>{
  guard();const before=f.raw.prepare('SELECT * FROM booking_monthly_contracts').get() as Record<string,unknown>;clear();
  const after=f.raw.prepare('SELECT * FROM booking_monthly_contracts').get() as Record<string,unknown>;
  expect(after).toMatchObject({customer_id:null,payment_method_id:null,request_json:'{}',name:before.name});
  for(const key of ['amount','currency','version','state','tenant_id','account_id','friend_id','contract_id','created_at','consented_at'])expect(after[key]).toEqual(before[key]);
  clear();expect(f.raw.prepare('SELECT * FROM booking_monthly_contracts').get()).toEqual(after);
  expect(f.raw.pragma('foreign_key_check')).toEqual([]);
});
it.each(['missing','otherTenant','otherTable','finished','notExpired','restored','musuboLive'])(
  'guardの条件が欠ければ更新を拒む: %s',kind=>{
    if(kind==='otherTenant')guard('other');else if(kind==='otherTable')guard('t','booking_payments');else if(kind!=='missing')guard();
    if(kind==='finished')f.raw.exec("UPDATE tenants SET data_purged_at='2026-11-01' WHERE id='t'");
    if(kind==='notExpired')f.raw.exec("UPDATE tenants SET retention_anchor_at='2026-11-09' WHERE id='t'");
    if(kind==='restored')f.raw.exec("UPDATE tenants SET plan_status='active' WHERE id='t'");
    if(kind==='musuboLive')f.raw.exec("INSERT INTO musubo_tenant_billing(tenant_id,pricing_snapshot_json,pricing_selection_json,pricing_consented_at,billing_interval,status,created_at,updated_at) VALUES('t','{}','{}','2026-01-01','month','active','2026-01-01','2026-01-01')");
    const before=f.raw.prepare('SELECT * FROM booking_monthly_contracts').get();expect(clear).toThrow();
    expect(f.raw.prepare('SELECT * FROM booking_monthly_contracts').get()).toEqual(before);
  });
it.each(["amount=amount+1","version=version+1","state='expired'","created_at='2020-01-01'","account_id='a2'","request_json='{\"private\":\"new\"}'"])(
  '空にする以外の変更を混ぜた更新を拒む: %s',change=>{
    guard();const before=f.raw.prepare('SELECT * FROM booking_monthly_contracts').get();
    expect(()=>f.raw.exec(`UPDATE booking_monthly_contracts SET request_json='{}',${change} WHERE id='contract'`)).toThrow();
    expect(f.raw.prepare('SELECT * FROM booking_monthly_contracts').get()).toEqual(before);
  });
it('請求・台帳の行の削除禁止はguardを入れても変えない',()=>{
  guard();expect(()=>f.raw.exec("DELETE FROM booking_monthly_contracts WHERE id='contract'")).toThrow();
});

it('月謝の全消去は自由文と顧客の識別子だけを空にし、契約・請求額・関連を保つ',async()=>{
  monthlyCycle(f,{paid:true});
  const contractName=(f.raw.prepare("SELECT name FROM booking_monthly_contracts WHERE id='contract'").get() as {name:string}).name;
  const contract=f.raw.prepare("SELECT amount,currency,version,state,tenant_id,account_id,friend_id,class_id FROM booking_monthly_contracts WHERE id='contract'").get();
  const cycle=f.raw.prepare("SELECT amount,currency,state,contract_id,tenant_id,account_id FROM booking_monthly_cycles WHERE id='cycle'").get();
  const other=f.raw.prepare("SELECT * FROM line_accounts WHERE id='b'").get();
  const result=await processTenantDataPurge({DB:f.db,TENANT_PERSONAL_DATA_PURGE_ENABLED:'true'},{now:monthlyNow});
  expect(result,JSON.stringify(f.raw.prepare("SELECT after_json FROM audit_events WHERE action='tenant_data.purge_failed'").all())).toMatchObject({completed:1,failedTenants:0});
  expect(f.raw.prepare("SELECT customer_id,payment_method_id,request_json,name FROM booking_monthly_contracts WHERE id='contract'").get()).toEqual({customer_id:null,payment_method_id:null,request_json:'{}',name:contractName});
  expect(f.raw.prepare("SELECT amount,currency,version,state,tenant_id,account_id,friend_id,class_id FROM booking_monthly_contracts WHERE id='contract'").get()).toEqual(contract);
  expect(f.raw.prepare("SELECT amount,currency,state,contract_id,tenant_id,account_id FROM booking_monthly_cycles WHERE id='cycle'").get()).toEqual(cycle);
  expect(f.raw.prepare("SELECT channel_access_token,channel_secret FROM line_accounts WHERE id='a'").get()).toEqual({channel_access_token:'',channel_secret:''});
  expect(f.raw.prepare("SELECT * FROM line_accounts WHERE id='b'").get()).toEqual(other);
  expect(f.raw.pragma('foreign_key_check')).toEqual([]);
});
