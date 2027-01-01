import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  closeAffiliateAccountSettlement,
  createStepUpGrant,
  encryptCredential,
  getClosedAccountSettlement,
  previewAffiliateAccountSettlement,
  saveAffiliateBankProfile,
  setConversionApproval,
} from '@line-crm/db';
import type { Env } from '../worker-env.js';
import { createTestD1, type SqliteD1 } from '../test-utils/d1-sqlite.js';
import { sha256Hex } from '../middleware/auth.js';
import { deleteCustomerData } from '../services/customer-data-deletion.js';
import { affiliatePayouts } from './affiliate-payouts.js';
import { affiliates } from './affiliates.js';

const TENANT_ID = 't-payout-d';
const ACCOUNT_ID = 'acc-payout-d';
const KEY = Buffer.alloc(32, 9).toString('base64');
const SESSION_TOKEN = 'sess-token-payout-d';
const STAFF = {
  id: 'staff-payout-d',
  name: '経理担当',
  role: 'owner' as const,
  tenantId: TENANT_ID,
  readOnly: false,
  accessLevel: 'full' as const,
};

function createMemoryR2() {
  const objects = new Map<string, { bytes: Uint8Array; customMetadata?: Record<string, string> }>();
  return {
    objects,
    bucket: {
      async list({prefix='',cursor}:{prefix?:string;cursor?:string}={}) {
        const keys=[...objects.keys()].filter(k=>k.startsWith(prefix)&&(!cursor||k>cursor)).sort();const page=keys.slice(0,1000);
        return {objects:page.map(key=>({key})),truncated:keys.length>1000,cursor:page.at(-1)};
      },
      async put(key: string, value: Uint8Array | ArrayBuffer | string, opts?: { customMetadata?: Record<string, string> }) {
        const bytes =
          typeof value === 'string'
            ? new TextEncoder().encode(value)
            : value instanceof Uint8Array
              ? value
              : new Uint8Array(value);
        objects.set(key, { bytes, customMetadata: opts?.customMetadata });
      },
      async head(key: string) {
        const found = objects.get(key);
        return found ? { customMetadata: found.customMetadata ?? {} } : null;
      },
      async get(key: string) {
        const found = objects.get(key);
        return found ? { body: found.bytes } : null;
      },
      async delete(key: string|string[]) {
        for(const k of [key].flat())objects.delete(k);
      },
    },
  };
}

describe('書き出しと削除の再試行', () => {
  let sqlite: SqliteD1;
  let db: D1Database;
  let r2: ReturnType<typeof createMemoryR2>;

  afterEach(()=>sqlite?.raw.close());
  function makeApp() {
    const app = new Hono<Env>();
    app.use('*', async (c, next) => {
      c.env = {
        ...(c.env as object),
        DB: db,
        IMAGES: r2.bucket as unknown as R2Bucket,
        LINE_CREDENTIAL_ENCRYPTION_KEY: KEY,
      } as unknown as Env['Bindings'];
      c.set('staff', STAFF as never);
      await next();
    });
    app.route('/', affiliatePayouts);
    app.route('/', affiliates);
    return app;
  }

  beforeEach(async () => {
    sqlite = createTestD1();
    sqlite.raw.pragma('foreign_keys = ON');
    const origBatch = sqlite.db.batch.bind(sqlite.db);
    db = new Proxy(sqlite.db, {
      get(target, prop, receiver) {
        if (prop === 'batch') {
          return async <T = unknown>(stmts: D1PreparedStatement[]) => {
            const res = await origBatch<T>(stmts);
            return res.map((r) => ({ ...r, success: r.success ?? true }));
          };
        }
        return Reflect.get(target, prop, receiver);
      },
    });
    r2 = createMemoryR2();

    const encTok = await encryptCredential('tok', KEY);
    const encSec = await encryptCredential('sec', KEY);
    sqlite.raw
      .prepare(
        `INSERT INTO tenants (id, name, status, plan_key) VALUES (?, '検証会社', 'active', 'standard')`,
      )
      .run(TENANT_ID);
    sqlite.raw
      .prepare(
        `INSERT INTO staff_members (id, tenant_id, name, email, role, access_level, is_active, api_key)
         VALUES (?, ?, ?, 'owner@example.com', 'owner', 'full', 1, 'api-key-payout-d')`,
      )
      .run(STAFF.id, TENANT_ID, STAFF.name);
    sqlite.raw
      .prepare(
        `INSERT INTO line_accounts (id, channel_id, name, channel_access_token, channel_secret, tenant_id, is_active)
         VALUES (?, 'ch-d', '本店LINE', ?, ?, ?, 1)`,
      )
      .run(ACCOUNT_ID, encTok, encSec, TENANT_ID);

    sqlite.raw.exec(`
      INSERT OR IGNORE INTO mileage_programs (id, code, name, created_at, updated_at)
      VALUES ('default', 'default', '既定マイル', '2026-08-01T00:00:00.000Z', '2026-08-01T00:00:00.000Z');

      INSERT INTO friends (id, line_user_id, display_name, line_account_id, is_following)
      VALUES
        ('f-live', 'U-live', '田中太郎', '${ACCOUNT_ID}', 1),
        ('f-del', 'U-del', '佐藤花子', '${ACCOUNT_ID}', 1),
        ('f-buyer-1', 'U-b1', '購入者1', '${ACCOUNT_ID}', 1),
        ('f-buyer-2', 'U-b2', '購入者2', '${ACCOUNT_ID}', 1);

      INSERT INTO affiliates (id, name, code, commission_rate, friend_id, tenant_id, line_account_id, hold_days)
      VALUES
        ('aff-live', '田中太郎', 'tanaka01', 0, 'f-live', '${TENANT_ID}', '${ACCOUNT_ID}', 0),
        ('aff-del', '佐藤花子', 'sato02', 0, 'f-del', '${TENANT_ID}', '${ACCOUNT_ID}', 0);

      INSERT INTO conversion_points (id, name, event_type, value, line_account_id, tenant_id)
      VALUES ('cp-1', '定期購入', 'purchase', 10000, '${ACCOUNT_ID}', '${TENANT_ID}');

      INSERT INTO affiliate_offers (id, name, reward_amount, line_account_id, created_at)
      VALUES
        ('of-live', '通常紹介案件', 5000, '${ACCOUNT_ID}', '2026-08-01T00:00:00.000Z'),
        ('of-del', '特別紹介案件', 3000, '${ACCOUNT_ID}', '2026-08-01T00:00:00.000Z');

      INSERT INTO affiliate_links (id, affiliate_id, ref_code, line_account_id, offer_id, created_at)
      VALUES
        ('lnk-live', 'aff-live', 'ref-live', '${ACCOUNT_ID}', 'of-live', '2026-08-01T00:00:00.000Z'),
        ('lnk-del', 'aff-del', 'ref-del', '${ACCOUNT_ID}', 'of-del', '2026-08-01T00:00:00.000Z');

      INSERT INTO conversion_events (id, conversion_point_id, friend_id, affiliate_id, attributed_ref_code, approval_status, value_snapshot, tenant_id, created_at)
      VALUES
        ('ce-live', 'cp-1', 'f-buyer-1', 'aff-live', 'ref-live', 'pending', 10000, '${TENANT_ID}', '2026-08-10T00:00:00.000Z'),
        ('ce-del', 'cp-1', 'f-buyer-2', 'aff-del', 'ref-del', 'pending', 10000, '${TENANT_ID}', '2026-08-11T00:00:00.000Z');
    `);

    await setConversionApproval(db, 'ce-live', 'approved');
    await setConversionApproval(db, 'ce-del', 'approved');
    sqlite.raw.exec(`
      UPDATE conversion_events SET approved_at = '2026-08-12T00:00:00.000Z' WHERE id IN ('ce-live', 'ce-del');
    `);

    await saveAffiliateBankProfile(db, {
      tenantId: TENANT_ID,
      lineAccountId: ACCOUNT_ID,
      affiliateId: 'aff-live',
      bankCode: '0001',
      bankName: 'みずほ銀行',
      branchCode: '001',
      branchName: '東京営業部',
      accountType: 'ordinary',
      encryptedAccountNumber: await encryptCredential('1234567', KEY),
      accountLast4: '4567',
      accountHolderName: 'ﾀﾅｶ ﾀﾛｳ',
      accountFingerprint: 'fp-live',
      expectedVersion: 0,
      idempotencyKey: 'bank-live',
      requestFingerprint: 'bank-live',
    });
    await saveAffiliateBankProfile(db, {
      tenantId: TENANT_ID,
      lineAccountId: ACCOUNT_ID,
      affiliateId: 'aff-del',
      bankCode: '0005',
      bankName: '三菱UFJ銀行',
      branchCode: '002',
      branchName: '渋谷支店',
      accountType: 'ordinary',
      encryptedAccountNumber: await encryptCredential('7654321', KEY),
      accountLast4: '4321',
      accountHolderName: 'ｻﾄｳ ﾊﾅｺ',
      accountFingerprint: 'fp-del',
      expectedVersion: 0,
      idempotencyKey: 'bank-del',
      requestFingerprint: 'bank-del',
    });
  });

  async function issueExportStepUpToken(): Promise<string> {
    const rawToken = `stepup-${crypto.randomUUID()}`;
    await createStepUpGrant(db, {
      staffId: STAFF.id,
      purpose: 'affiliate.payout.export',
      tokenHash: await sha256Hex(rawToken),
      sessionTokenHash: null,
      expiresAt: new Date(Date.now() + 300_000).toISOString(),
    });
    return rawToken;
  }

  const P={tenantId:TENANT_ID,lineAccountId:ACCOUNT_ID,periodFrom:'2026-08-01T00:00:00.000Z',periodTo:'2026-08-31T23:59:59.000Z'};
  const all=(q:string)=>sqlite.raw.prepare(q).all() as any[];
  // 本物の R2 と同じく、空のキーは断る
  const bucket=()=>({...r2.bucket,put:async(k:string,v:any,o?:any)=>{if(!k)throw new Error('empty key');return r2.bucket.put(k,v,o);},head:async(k:string)=>{if(!k)throw new Error('empty key');return r2.bucket.head(k);},delete:async(k:string|string[])=>{for(const x of [k].flat())r2.objects.delete(x);}});
  const del=async(images:any=bucket(),d:any=db,friend='f-del'):Promise<any>=>{try{return await deleteCustomerData({DB:d,IMAGES:images} as never,{kind:'friend_data',id:friend,friendId:friend,accountId:ACCOUNT_ID,lineUserId:friend==='f-del'?'U-del':'U-live'},STAFF.id);}catch(e:any){return {status:e.status,code:e.code,msg:String(e)};}};
  async function call(path:string,body:any,key:string,step=false){const app=makeApp();const r=await app.request('http://localhost'+path,{method:'POST',headers:{'Content-Type':'application/json','Idempotency-Key':key.padEnd(20,'0'),...(step?{'X-Step-Up-Token':await issueExportStepUpToken()}:{}),Authorization:`Bearer ${SESSION_TOKEN}`},body:JSON.stringify(body)});return {status:r.status,json:await r.json().catch(()=>null) as any};}
  async function close(period=P,key='c'){const p=await previewAffiliateAccountSettlement(db,period);const c:any=await closeAffiliateAccountSettlement(db,{...period,expectedPreviewVersion:p.previewVersion,actorId:STAFF.id,idempotencyKey:key,requestFingerprint:key});return c;}
  const mk=(c:any,key='b')=>call('/api/affiliate-payout-batches',{lineAccountId:ACCOUNT_ID,settlementId:c.settlementId,expectedVersion:1,bankFormat:'zengin_csv'},key);
  const exp=(id:string,v:number,key='x')=>call(`/api/affiliate-payout-batches/${id}/export`,{lineAccountId:ACCOUNT_ID,expectedVersion:v},key,true);
  const stm=(c:any,aff:string,key:string)=>call('/api/affiliate-statements',{lineAccountId:ACCOUNT_ID,settlementId:c.settlementId,affiliateId:aff,expectedVersion:1},key);
  const get=async(u:string)=>{const r=await makeApp().request('http://localhost'+u);return {status:r.status,text:await r.text()};};
  const csvs=()=>[...r2.objects].filter(([k])=>k.endsWith('.csv')).map(([k,o])=>({key:k.slice(-41),sato:new TextDecoder().decode(o.bytes).includes('7654321')}));
  const summary=async()=>{const s=await getClosedAccountSettlement(db,P);return {total:s?.totalAmount,batch:s?.batch,people:s?.affiliates.map((a:any)=>[a.affiliateName,a.code,a.amount,a.payoutStatus,a.statementIssued])};};
  const names=()=>all("SELECT affiliate_id,json_extract(snapshot_json,'$.affiliateName') n,pdf_object_key k FROM affiliate_statements");
  const journal=()=>all("SELECT action FROM operation_audit WHERE target_kind='customer_deletion'");
  const preview=async(aff='aff-del')=>{const r=await makeApp().request(`http://localhost/api/affiliate-payments/${aff}/preview?lineAccountId=${ACCOUNT_ID}`);return {status:r.status,json:await r.json() as any};};
  const log=(scenario:string,v:any)=>{
    if(scenario==='J'){expect(v.e1[0]).toBe(200);expect(v.e2[0]).toBe(200);}
    if(scenario==='K'){expect(v.newPress[0]).toBe(200);expect(v.d2.deleted).toBe(true);}
    if(scenario==='L2'){expect(v.good).toBe(200);expect(v.late).toBe(409);expect(v.link).toBe(200);}
    if(scenario==='N1')expect(v.preview.retainedName).toBe('佐藤花子');
    if(scenario==='N2'){expect(v.preview.retainedName).toBe('佐藤花子');expect(v.preview.amount).toBeGreaterThan(0);}
    if(scenario==='O'){expect(v.records.data.items[0].notificationStatus).toBe('skipped');}
  };
  const oldBooking=()=>{const cols=all('PRAGMA table_info(bookings)');sqlite.raw.prepare("INSERT INTO line_accounts (id, channel_id, name, channel_access_token, channel_secret, tenant_id, is_active) VALUES ('acc-2','ch-2','2号店','x','x',?,1)").run(TENANT_ID);const row:any={id:'bk-old',friend_id:'f-del',line_account_id:'acc-2',status:'completed'};
    for(const c of cols)if(c.notnull&&c.dflt_value==null&&!(c.name in row))row[c.name]=/INT|REAL/.test(c.type)?1:/(_at|start|end)/.test(c.name)?'2026-08-01T00:00:00.000Z':'x';
    sqlite.raw.pragma('foreign_keys = OFF');const k=Object.keys(row);sqlite.raw.prepare(`INSERT INTO bookings(${k.join(',')}) VALUES(${k.map(()=>'?').join(',')})`).run(...k.map(x=>row[x]));sqlite.raw.pragma('foreign_keys = ON');};
  it.each([['deleting',60_000,409],['deleting',-1,200],['retryable',60_000,200]])('削除の印 %s・期限差%s の間の書き出し',async(action,offset,status)=>{
    const closed=await close();const batch=await mk(closed);
    sqlite.raw.prepare("INSERT INTO operation_audit(id,target_kind,target_id,action,actor_id,friend_id,detail_json) VALUES('deletion-fixture','customer_deletion','f-del',?,'staff-payout-d','f-del',?)").run(action,JSON.stringify({leaseUntil:Date.now()+Number(offset)}));
    const result=await exp(batch.json.data.id,1);
    expect(result.status).toBe(status);
    if(status===409)expect(result.json).toMatchObject({code:'CUSTOMER_DELETION_RUNNING',error:'お客さまの削除中です。少し待ってから、もう一度押してください'});
  });
  it('J 削除が毎回断られる人がいる締めのCSV',async()=>{const c=await close();const b=await mk(c);let bk:any='ok';try{oldBooking();}catch(e){bk=String(e);}
    const d1=await del();const e1=await exp(b.json.data.id,1,'j1');const d2=await del();const e2=await exp(b.json.data.id,(await summary()).batch!.version,'j2');log('J',{bk,d1,journal:journal(),e1:[e1.status,e1.json?.code,e1.json?.error],d2,e2:[e2.status,e2.json?.error],csv:csvs()});});
  it('K 受け取れるCSVがある時に削除が1回失敗し、やり直していない',async()=>{const c=await close();const b=await mk(c);const e=await exp(b.json.data.id,1);const before=csvs().length;
    let armed=false;const im:any={...bucket()};const od=im.delete;im.delete=async(k:any)=>{await od(k);armed=true;};const bad=new Proxy(db,{get(t,p,r){if(p==='batch')return async(x:any[])=>{if(armed&&x.length>5){armed=false;throw new Error('D1');}return (t as any).batch(x);};return Reflect.get(t,p,r);}});
    const d=await del(im,bad);const g=await get(e.json.data.downloadUrl);const v=(await summary()).batch!.version;const e2=await exp(b.json.data.id,v,'k2');const e3=await exp(b.json.data.id,1,'x');const s=await summary();const d2=await del();const s2=await summary();const e4=await exp(b.json.data.id,s2.batch!.version,'k4');
    log('K',{before,v,d,journal:journal(),link:g.status,newPress:[e2.status,e2.json?.error],samePress:[e3.status,e3.json?.error],batch:s.batch,d2,after:[e4.status,csvs()]});});
  it('L2 古い中身の書き出しが、削除の後に作られた正しいCSVを消す',async()=>{const c=await close();const b=await mk(c);const base=r2.bucket.list;let out:any={};let good:any;
    r2.bucket.list=(async(o:any)=>{r2.bucket.list=base;const d=await del();const s=await summary();good=await exp(b.json.data.id,s.batch!.version,'g1');out.d=d;out.good=good.status;return base(o);}) as any;
    const late=await exp(b.json.data.id,1,'late');out.late=late.status;out.csv=csvs();out.link=(await get(good.json.data.downloadUrl)).status;const s=await summary();const again=await exp(b.json.data.id,s.batch!.version,'g2');out.again=again.status;out.linkAgain=(await get(again.json.data.downloadUrl)).status;log('L2',out);});
  const P9={...P,periodFrom:'2026-09-01T00:00:00.000Z',periodTo:'2026-09-30T23:59:59.000Z'};
  const second=async()=>{sqlite.raw.exec(`INSERT INTO conversion_events (id, conversion_point_id, friend_id, affiliate_id, attributed_ref_code, approval_status, value_snapshot, tenant_id, created_at) VALUES ('ce-del9','cp-1','f-buyer-2','aff-del','ref-del','pending',10000,'${TENANT_ID}','2026-09-05T00:00:00.000Z')`);await setConversionApproval(db,'ce-del9','approved');sqlite.raw.exec("UPDATE conversion_events SET approved_at='2026-09-06T00:00:00.000Z' WHERE id='ce-del9'");};
  it('N1 8月は受け取り済み、9月は明細だけ出して削除：名前',async()=>{const c=await close();await stm(c,'aff-del','s8');const b=await mk(c);const e=await exp(b.json.data.id,1);await get(e.json.data.downloadUrl);
    await second();const c9=await close(P9,'c9');await new Promise(r=>setTimeout(r,20));const st=await stm(c9,'aff-del','s9');const d=await del();const p=await preview();log('N1',{c9:c9.kind,st:st.status,d,names:names(),august:(await summary()).people,preview:p.json.data});});
  it('N2 8月は受け取り済み、9月の報酬は未確定で削除：窓に渡る物',async()=>{const c=await close();const b=await mk(c);const e=await exp(b.json.data.id,1);await get(e.json.data.downloadUrl);await second();const d=await del();const p=await preview();log('N2',{d,preview:p.json.data,audit:all("SELECT action,target_id,after_json FROM audit_events WHERE action LIKE '%retained%'"),other:(await preview('aff-live')).json.data.retainedName});});
  it('O 名前だけの控えの知らせを、2つの画面で比べる',async()=>{const c=await close();const b=await mk(c);const e=await exp(b.json.data.id,1);await get(e.json.data.downloadUrl);await del();const r=await makeApp().request(`http://localhost/api/affiliate-payments/aff-del/settlements?lineAccountId=${ACCOUNT_ID}`);const issued=await stm(c,'aff-del','o1');const r2x=await makeApp().request(`http://localhost/api/affiliate-payments/aff-del/settlements?lineAccountId=${ACCOUNT_ID}`);
    const s=await getClosedAccountSettlement(db,P);log('O',{before:await r.json(),issued:issued.json.notificationStatus,records:await r2x.json(),resume:s?.affiliates.find((a:any)=>a.affiliateId==='aff-del')});});
});
