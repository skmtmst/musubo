import { listTestR2Objects } from '../test-utils/r2-list.js';
import { inspectPersonalDataMarkers } from '@line-crm/db/test/personal-data-markers.js';
import { describe, expect, it, vi } from 'vitest';
import { createTestD1 } from '../test-utils/d1-sqlite.js';
import { processTenantDataPurge } from './tenant-data-purge.js';
import { prepareBillingInvoiceArchive, expireBillingInvoiceArchives, billingInvoiceRetentionDeadline, inspectTenantPersonalData } from '@line-crm/db';
import { invoiceArchiveInput } from './billing-invoice-archive.js';
const NOW='2026-12-01T00:00:00.000Z';
function setup(musubo = false){
  const sqlite=createTestD1({foreignKeys:true,now:()=>new Date(NOW)});
  sqlite.raw.exec(`INSERT INTO tenants(id,name,legal_company_name,contact_name,contact_email,company_address,plan_status,retention_anchor_at)
    VALUES('ended','marker-name','marker-company','marker-contact','marker-mail','marker-address','exempt','2026-01-01'),
    ('live','other-company','other-company','other-contact','other-mail','other-address','active',NULL);
    INSERT INTO musubo_tenant_billing(tenant_id,pricing_snapshot_json,billing_interval,status,created_at,updated_at)
    VALUES('ended','{}','month','ended','2026-01-01','2026-01-01');
    INSERT INTO line_accounts(id,tenant_id,name,channel_id,channel_access_token,channel_secret)
    VALUES('account','ended','marker-line-name','marker-channel','marker-token','marker-secret');
    INSERT INTO billing_invoices(id,tenant_id,amount_due,amount_paid,amount_refunded,created_at,synced_at,hosted_invoice_url)
    VALUES('invoice','ended',100,100,10,'2026-01-01','2026-01-01','marker-hosted');`);
  if (!musubo) sqlite.raw.exec("UPDATE tenants SET plan_status='canceled' WHERE id='ended'; DELETE FROM musubo_tenant_billing WHERE tenant_id='ended'");
  return sqlite;
}
describe('退会した会社の個人の項目',()=>{
  it('明示許可が無くても従来の消去を完了し、個人項目は再承認の対象に残す',async()=>{
    const s=setup();
    const result=await processTenantDataPurge({DB:s.db},{now:NOW});
    expect(result.personalDataDisabled).toBe(true);expect(result.completed).toBe(1);
    expect(s.raw.prepare("SELECT name,contact_email FROM tenants WHERE id='ended'").get()).toEqual({name:'marker-name',contact_email:'marker-mail'});
    expect((await inspectTenantPersonalData(s.db,'ended',NOW))?.targetKind).toBe('reapproval_required');
    expect((await inspectTenantPersonalData(s.db,'ended',NOW))?.rows).toBeDefined();
    s.raw.close();
  });
  it('宛名の控えを先に作り、通常の会社情報と請求URLを空にする。他社と金額は維持',async()=>{
    const s=setup();const live=s.raw.prepare("SELECT * FROM tenants WHERE id='live'").get();
    const result=await processTenantDataPurge({DB:s.db,TENANT_PERSONAL_DATA_PURGE_ENABLED:'true'},{now:NOW});
    expect(result).toMatchObject({completed:1,failedTenants:0,missingArchiveItems:1});
    expect(s.raw.prepare("SELECT name,contact_name,contact_email,company_address FROM tenants WHERE id='ended'").get()).toEqual({name:'',contact_name:null,contact_email:null,company_address:null});
    expect(s.raw.prepare("SELECT amount_due,amount_paid,amount_refunded,hosted_invoice_url FROM billing_invoices WHERE id='invoice'").get()).toEqual({amount_due:100,amount_paid:100,amount_refunded:10,hosted_invoice_url:null});
    expect(s.raw.prepare("SELECT company_name,contact_name,address,line_items_json FROM billing_invoice_archives").get()).toEqual({company_name:'marker-company',contact_name:'marker-contact',address:'marker-address',line_items_json:null});
    expect(s.raw.prepare("SELECT * FROM tenants WHERE id='live'").get()).toEqual(live);
    const matches: Array<{table:string;column:string;count:number}> = [];
    let offset: number | null = 0;
    while (offset !== null) {
      const page = await inspectPersonalDataMarkers(s.db, ['marker-'], offset);
      matches.push(...page.matches); offset = page.nextOffset;
    }
    expect(matches.map(row => `${row.table}.${row.column}`).sort()).toEqual([
      'billing_invoice_archives.address','billing_invoice_archives.company_name','billing_invoice_archives.contact_name',
    ]);
    const again=await processTenantDataPurge({DB:s.db,TENANT_PERSONAL_DATA_PURGE_ENABLED:'true'},{now:NOW});expect(again.completed).toBe(0);
    s.raw.close();
  });
  it('請求の保存に失敗したら宛名と完了印を残し、表を復旧した回で続ける',async()=>{
    const s=setup();s.raw.exec('ALTER TABLE billing_invoice_archives RENAME TO archive_unavailable');
    const result=await processTenantDataPurge({DB:s.db,TENANT_PERSONAL_DATA_PURGE_ENABLED:'true'},{now:NOW}).catch(()=>null);
    expect(result?.completed??0).toBe(0);
    expect(s.raw.prepare("SELECT name,data_purged_at FROM tenants WHERE id='ended'").get()).toEqual({name:'marker-name',data_purged_at:null});
    s.raw.exec('ALTER TABLE archive_unavailable RENAME TO billing_invoice_archives');
    expect((await processTenantDataPurge({DB:s.db,TENANT_PERSONAL_DATA_PURGE_ENABLED:'true'},{now:NOW})).completed).toBe(1);
    s.raw.close();
  });
});
describe('請求の控え',()=>{
  it('内訳は許可した項目だけにし、再送・古い通知で宛名と金額を巻き戻さない',async()=>{
    const s=setup();
    const invoice={id:'copy',created:1767225600,customer_name:'invoice-company',customer_email:'private-mail',customer_address:{line1:'invoice-address',phone:'private-phone'},amount_due:200,amount_paid:200,currency:'jpy',lines:{data:[{description:'item',amount:200,quantity:2,price:{unit_amount:100},metadata:{private:'secret'}}]}};
    const first=invoiceArchiveInput(invoice,'ended',100);
    expect(JSON.stringify(first)).not.toContain('private-');expect(first.lineItemsJson).not.toContain('secret');
    await prepareBillingInvoiceArchive(s.db,first).run();
    await prepareBillingInvoiceArchive(s.db,{...first,companyName:'changed',amountPaid:190,sourceEventCreated:90}).run();
    expect(s.raw.prepare("SELECT company_name,amount_paid FROM billing_invoice_archives WHERE invoice_id='copy'").get()).toEqual({company_name:'invoice-company',amount_paid:200});
    await prepareBillingInvoiceArchive(s.db,{...first,companyName:'changed',amountRefunded:20,sourceEventCreated:101}).run();
    expect(s.raw.prepare("SELECT company_name,amount_refunded FROM billing_invoice_archives WHERE invoice_id='copy'").get()).toEqual({company_name:'invoice-company',amount_refunded:20});
    s.raw.close();
  });
  it('期限後は宛名と内訳だけを消し、再送でも復元しない',async()=>{
    const s=setup();const input={invoiceId:'expired',tenantId:'ended',companyName:'private-company',invoicedAt:'2010-01-31T00:00:00Z',currency:'jpy',amountDue:10,amountPaid:10,lineItemsJson:'[{"name":"private-item"}]',now:'2011-01-01T00:00:00Z',sourceEventCreated:1};
    expect(billingInvoiceRetentionDeadline(input.invoicedAt)).toBe('2020-12-31T15:00:00.000Z');
    await prepareBillingInvoiceArchive(s.db,input).run();
    expect(await expireBillingInvoiceArchives(s.db,NOW)).toBe(1);
    await prepareBillingInvoiceArchive(s.db,{...input,now:NOW,sourceEventCreated:2}).run();
    expect(s.raw.prepare("SELECT company_name,contact_name,address,line_items_json,amount_paid FROM billing_invoice_archives WHERE invoice_id='expired'").get()).toEqual({company_name:null,contact_name:null,address:null,line_items_json:null,amount_paid:10});s.raw.close();
  });
});

it.each([
  ['2026-12-26','2037-12-31T15:00:00.000Z'],
  ['2026-06-30','2036-12-31T15:00:00.000Z'],
  ['2026-07-01','2037-12-31T15:00:00.000Z'],
  ['2026-06-30T14:59:59Z','2036-12-31T15:00:00.000Z'],
  ['2026-06-30T15:00:00Z','2037-12-31T15:00:00.000Z'],
  ['2024-02-29','2034-12-31T15:00:00.000Z'],
])('日本の年度・月末・うるう年で期限を決める %s',(input,expected)=>{
  expect(billingInvoiceRetentionDeadline(input)).toBe(expected);
});

it('再送・設定変更で既存期限を短くしない。期限が延びた時は消去前に延ばす',async()=>{
  const s=setup();const input={invoiceId:'long',tenantId:'ended',invoicedAt:'2026-12-26',currency:'jpy',amountDue:10,amountPaid:10,now:NOW,sourceEventCreated:1};
  await prepareBillingInvoiceArchive(s.db,input).run();
  s.raw.exec("UPDATE billing_invoice_archives SET retain_until='2040-01-01T00:00:00Z' WHERE invoice_id='long'");
  await prepareBillingInvoiceArchive(s.db,{...input,sourceEventCreated:2}).run();
  expect(s.raw.prepare("SELECT retain_until FROM billing_invoice_archives WHERE invoice_id='long'").get()).toEqual({retain_until:'2040-01-01T00:00:00Z'});
  expect(await expireBillingInvoiceArchives(s.db,'2039-01-01T00:00:00Z')).toBe(0);
  s.raw.exec("UPDATE billing_invoice_archives SET retain_until='2027-01-01T00:00:00Z' WHERE invoice_id='long'");
  expect(await expireBillingInvoiceArchives(s.db,'2028-01-01T00:00:00Z')).toBe(0);
  expect(s.raw.prepare("SELECT retain_until FROM billing_invoice_archives WHERE invoice_id='long'").get()).toEqual({retain_until:'2037-12-31T15:00:00.000Z'});s.raw.close();
});

it.each([undefined,'false','TRUE'])('musubo終了の会社は許可なしでは要請があっても行も画像も消さない: %s', async flag => {
  const s=setup(true);
  s.raw.exec("UPDATE tenants SET purge_requested_at='2026-01-01' WHERE id='ended'");
  s.raw.exec("INSERT INTO media(id,kind,filename,mime_type,size_bytes,r2_key,line_account_id) VALUES('private-media','image','fixture','image/png',1,'private-key','account')");
  const images={list: async (options: R2ListOptions) => listTestR2Objects([], options), delete:vi.fn()} as unknown as R2Bucket;
  const before=s.raw.prepare("SELECT * FROM tenants WHERE id='ended'").get();
  const result=await processTenantDataPurge({DB:s.db,IMAGES:images,TENANT_PERSONAL_DATA_PURGE_ENABLED:flag},{now:NOW});
  expect(result).toMatchObject({tenants:0,deletedRows:0,deletedObjects:0,completed:0});
  expect(s.raw.prepare("SELECT * FROM tenants WHERE id='ended'").get()).toEqual(before);
  expect(images.delete).not.toHaveBeenCalled();
  expect(s.raw.prepare("SELECT r2_key FROM media WHERE id='private-media'").get()).toEqual({r2_key:'private-key'});
  expect(s.raw.prepare("SELECT count(*) AS n FROM line_accounts WHERE tenant_id='ended'").get()).toEqual({n:1});
  s.raw.close();
});
it('musubo終了の会社も明示許可があれば削除を進める',async()=>{
  const s=setup(true);
  const result=await processTenantDataPurge({DB:s.db,TENANT_PERSONAL_DATA_PURGE_ENABLED:'true'},{now:NOW});
  expect(result).toMatchObject({completed:1,failedTenants:0});
  s.raw.close();
});

it('削除完了の会社も許可なしでは残った行を片付けない',async()=>{
  const s=setup(true);
  s.raw.exec("UPDATE tenants SET data_purged_at='2026-10-01' WHERE id='ended'");
  const result=await processTenantDataPurge({DB:s.db},{now:NOW});
  expect(result).toMatchObject({tenants:0,leftoverRows:0,leftoverObjects:0});
  expect(s.raw.prepare("SELECT id FROM line_accounts WHERE tenant_id='ended'").all()).toHaveLength(1);
  s.raw.close();
});

it('許可なしでも定時点検で終了済み会社の起点を一度補う',async()=>{
  const s=setup(true);
  s.raw.exec("UPDATE tenants SET retention_anchor_at=NULL,purge_requested_at='2026-01-01' WHERE id='ended'");
  expect((await processTenantDataPurge({DB:s.db},{now:NOW})).tenants).toBe(0);
  const anchor=()=>s.raw.prepare("SELECT retention_anchor_at,purge_requested_at FROM tenants WHERE id='ended'").get();
  expect(anchor()).toEqual({retention_anchor_at:'2026-12-01T09:00:00.000+09:00',purge_requested_at:'2026-01-01'});
  await processTenantDataPurge({DB:s.db},{now:'2026-12-02T00:00:00Z'});
  expect(anchor()).toEqual({retention_anchor_at:'2026-12-01T09:00:00.000+09:00',purge_requested_at:'2026-01-01'});
  s.raw.close();
});

it('再開手続き中は早期要請も期限も無効にし、行・画像・LINE使用を残す',async()=>{
  const s=setup(true);
  s.raw.exec(`UPDATE tenants SET purge_requested_at='2026-01-01' WHERE id='ended';
    UPDATE musubo_tenant_billing SET resumption_requested_at='2026-11-01',resumption_consented_at='2026-11-01',resumption_offer_json='{}',resumption_line_account_id='account',resumption_friend_count=0,resumption_friend_measured_on='2026-11-01' WHERE tenant_id='ended';
    INSERT INTO musubo_line_usage(line_account_id,tenant_id,status,updated_at) VALUES('account','ended','ended','2026-01-01');
    INSERT INTO media(id,kind,filename,mime_type,size_bytes,r2_key,line_account_id) VALUES('pending-media','image','fixture','image/png',1,'pending-key','account')`);
  const images={list: async (options: R2ListOptions) => listTestR2Objects([], options), delete:vi.fn()} as unknown as R2Bucket;
  const result=await processTenantDataPurge({DB:s.db,IMAGES:images,TENANT_PERSONAL_DATA_PURGE_ENABLED:'true'},{now:NOW});
  expect(result).toMatchObject({tenants:0,deletedRows:0,deletedObjects:0});
  expect(images.delete).not.toHaveBeenCalled();
  expect(s.raw.prepare("SELECT id FROM media WHERE id='pending-media'").get()).toBeDefined();
  expect(s.raw.prepare("SELECT line_account_id FROM musubo_line_usage WHERE tenant_id='ended'").all()).toHaveLength(1);
  s.raw.exec("UPDATE musubo_tenant_billing SET resumption_requested_at=NULL WHERE tenant_id='ended'");
  expect((await processTenantDataPurge({DB:s.db,IMAGES:images,TENANT_PERSONAL_DATA_PURGE_ENABLED:'true'},{now:NOW})).tenants).toBe(1);
  s.raw.close();
});

it.each(['exempt','canceled','trialing'])('musubo終了なら旧プランの状態によらず許可なしの行と画像を保つ: %s',async status=>{
  const s=setup(true);
  s.raw.prepare("UPDATE tenants SET plan_status=?,trial_ends_at='2025-01-01',retention_anchor_at=NULL,purge_requested_at='2026-01-01' WHERE id='ended'").run(status);
  s.raw.exec(`UPDATE musubo_tenant_billing SET ended_at='2026-11-20' WHERE tenant_id='ended';
    INSERT INTO media(id,kind,filename,mime_type,size_bytes,r2_key,line_account_id) VALUES('protected','image','fixture','image/png',1,'protected-key','account')`);
  const images={list: async (options: R2ListOptions) => listTestR2Objects([], options), delete:vi.fn()} as unknown as R2Bucket;
  const result=await processTenantDataPurge({DB:s.db,IMAGES:images},{now:NOW});
  expect(result).toMatchObject({anchoredTrials:0,tenants:0,deletedRows:0,deletedObjects:0});
  expect(images.delete).not.toHaveBeenCalled();
  expect(s.raw.prepare("SELECT id FROM media WHERE id='protected'").get()).toBeDefined();
  expect(s.raw.prepare("SELECT retention_anchor_at,purge_requested_at FROM tenants WHERE id='ended'").get())
    .toEqual({retention_anchor_at:'2026-12-01T09:00:00.000+09:00',purge_requested_at:'2026-01-01'});
  s.raw.close();
});
it.each(['canceled','trialing'])('musuboの行がない従来の終了会社は許可なしでも削除する: %s',async status=>{
  const s=setup();
  s.raw.prepare("UPDATE tenants SET plan_status=?,trial_ends_at='2025-01-01' WHERE id='ended'").run(status);
  expect(s.raw.prepare("SELECT count(*) AS n FROM musubo_tenant_billing WHERE tenant_id='ended'").get()).toEqual({n:0});
  expect((await processTenantDataPurge({DB:s.db},{now:NOW})).completed).toBe(1);
  s.raw.close();
});

it('同時に選んだ個人欄を後から消す実行は消去済み行を件数へ足さない',async()=>{
  const { clearTenantPersonalRows } = await import('./tenant-personal-data-purge.js');
  const s=setup();
  let prepared=0;
  let release!:()=>void;
  const bothPrepared=new Promise<void>(resolve=>{release=resolve});
  const prepare=async()=>{
    prepared++;
    if(prepared===2)release();
    await bothPrepared;
    return {pickSql:"SELECT rowid FROM tenants WHERE id='ended'",pickParams:[]};
  };
  try {
    const results=await Promise.all([1,2].map(()=>clearTenantPersonalRows(s.db,'ended',NOW,'tenant',prepare,5000,true)));
    expect(prepared).toBe(2);
    expect(results.map(result=>result.cleared).sort()).toEqual([0,1]);
    expect(s.raw.prepare("SELECT name,contact_email FROM tenants WHERE id='ended'").get()).toEqual({name:'',contact_email:null});
  }finally{s.raw.close()}
});
