import { inspectPersonalDataMarkers } from '@line-crm/db/test/personal-data-markers.js';
import { describe, expect, it } from 'vitest';
import { createTestD1 } from '../test-utils/d1-sqlite.js';
import { processTenantDataPurge } from './tenant-data-purge.js';
import { prepareBillingInvoiceArchive, expireBillingInvoiceArchives, billingInvoiceRetentionDeadline, inspectTenantPersonalData } from '@line-crm/db';
import { invoiceArchiveInput } from './billing-invoice-archive.js';
const NOW='2026-12-01T00:00:00.000Z';
function setup(){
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
