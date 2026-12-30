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
      async list({prefix='',cursor}: {prefix?:string;cursor?:string}={}) {
        const keys=[...objects.keys()].filter(key=>key.startsWith(prefix)).sort();
        const remaining=keys.filter(key=>!cursor||key>cursor), page=remaining.slice(0,1000);
        return {objects:page.map(key=>({key})),truncated:remaining.length>1000,cursor:page.at(-1)};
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
      async delete(key: string | string[]) {
        for(const item of [key].flat()) objects.delete(item);
      },
    },
  };
}

describe('紹介者削除と銀行用CSVの順序', () => {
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


  it.each([
    ['active', null, null, null, 200],
    ['canceled', '2099-01-01', null, null, 200],
    ['canceled', '2099-01-01', '2099-02-01', null, 200],
    ['canceled', '2020-01-01', null, null, 409],
    ['canceled', '2099-01-01', '2020-01-01', null, 409],
    ['active', null, null, '2020-01-01', 409],
  ])('会社の保存期限でCSVを判定する %s %s %s %s', async (status,anchor,requested,purged,expected) => {
    const c=await close(); const b=await mk(c);
    sqlite.raw.prepare('UPDATE tenants SET plan_status=?,retention_anchor_at=?,purge_requested_at=?,data_purged_at=? WHERE id=?').run(status,anchor,requested,purged,TENANT_ID);
    expect((await exp(b.json.data.id,1)).status).toBe(expected);
    expect([...r2.objects.keys()].filter(key=>key.endsWith('.csv')).length).toBe(expected===200?1:0);
  });

  it('送信記録がない古い明細を未送信と断定しない', async()=>{
    const c=await close(); const first=await stm(c,'aff-del','legacy-notice');
    expect([200,201]).toContain(first.status);
    sqlite.raw.exec('DELETE FROM outbound_send_requests');
    const replay=await stm(c,'aff-del','legacy-notice');
    expect(replay.json.notificationStatus).toBe('unknown');
    const reopened=await getClosedAccountSettlement(db,P);
    expect(reopened?.affiliates.find(item=>item.affiliateId==='aff-del')?.statementNotificationStatus).toBe('unknown');
  });

  it('CSV作成中に削除が確定したら、古い口座入りのファイルを確定しない',async()=>{
    const c=await close();const b=await mk(c);let release!:()=>void;let started!:()=>void;
    const ready=new Promise<void>(resolve=>{started=resolve});const gate=new Promise<void>(resolve=>{release=resolve});
    const put=r2.bucket.put;r2.bucket.put=async(...args)=>{started();await gate;return put(...args)};
    const exporting=exp(b.json.data.id,1);await ready;
    expect((await del()).deleted).toBe(true);release();
    expect((await exporting).status).toBe(409);
    expect([...r2.objects.keys()].filter(key=>key.endsWith('.csv'))).toEqual([]);
  });
  it('CSV受け取り中に削除が確定したら、古いファイルを渡さない',async()=>{
    const c=await close();const b=await mk(c);const e=await exp(b.json.data.id,1);
    let release!:()=>void;let started!:()=>void;
    const ready=new Promise<void>(resolve=>{started=resolve});const gate=new Promise<void>(resolve=>{release=resolve});
    const get=r2.bucket.get;r2.bucket.get=async(key)=>{const object=await get(key);started();await gate;return object};
    const downloading=makeApp().request('http://localhost'+e.json.data.downloadUrl);await ready;
    expect((await del()).deleted).toBe(true);release();expect((await downloading).status).toBe(409);
    expect(all("SELECT * FROM audit_events WHERE action='affiliate.payout.received'")).toEqual([]);
  });

  it('匿名化した明細の再発行は別々の保存場所を使う',async()=>{
    const c=await close();expect((await stm(c,'aff-del','statement-del')).status).toBe(201);expect((await stm(c,'aff-live','statement-live')).status).toBe(201);
    expect((await del()).deleted).toBe(true);expect((await del(bucket(),db,'f-live')).deleted).toBe(true);
    for(const [affiliate,key] of [['aff-del','statement-del'],['aff-live','statement-live']]){
      expect([200,201]).toContain((await stm(c,affiliate,key)).status);
    }
    const rows=all('SELECT pdf_object_key,snapshot_json FROM affiliate_statements');
    expect(new Set(rows.map(row=>row.pdf_object_key)).size).toBe(2);
    for(const row of rows){expect(row.pdf_object_key).not.toBe('');expect(r2.objects.has(row.pdf_object_key)).toBe(true);expect(JSON.parse(row.snapshot_json).affiliateName).toBe('');}
  });

  it('紹介者の行がない締めから残った人のCSVを作る',async()=>{
    const c=await close();
    sqlite.raw.pragma('foreign_keys=OFF');
    sqlite.raw.exec("UPDATE affiliate_settlement_lines SET affiliate_id_history='aff-del',affiliate_id=NULL WHERE affiliate_id='aff-del'; DELETE FROM affiliate_bank_profiles WHERE affiliate_id='aff-del'; DELETE FROM affiliates WHERE id='aff-del'");
    sqlite.raw.pragma('foreign_keys=ON');
    const b=await mk(c);expect(b.status).toBe(201);expect(b.json.data).toMatchObject({totalAmount:5000,excludedDeletedAmount:3000});
    const e=await exp(b.json.data.id,b.json.data.version);expect(e.status).toBe(200);
    const response=await makeApp().request('http://localhost'+e.json.data.downloadUrl);expect(response.status).toBe(200);
    const csv=await response.text();expect(csv).toContain('ﾀﾅｶ');expect(csv).not.toContain('ｻﾄｳ');
    expect(all('SELECT total_amount_minor FROM affiliate_settlements')).toEqual([{total_amount_minor:8000}]);
  });

  it('振込データの紹介者の行がなくても確認窓とCSVの内訳が一致する',async()=>{
    const c=await close();const b=await mk(c);expect(b.status).toBe(201);
    sqlite.raw.pragma('foreign_keys=OFF');
    sqlite.raw.exec("UPDATE affiliate_settlement_lines SET affiliate_id_history='aff-del',affiliate_id=NULL WHERE affiliate_id='aff-del'; DELETE FROM affiliate_bank_profiles WHERE affiliate_id='aff-del'; DELETE FROM affiliates WHERE id='aff-del'");
    sqlite.raw.pragma('foreign_keys=ON');
    const current=await getClosedAccountSettlement(db,P);expect(current?.batch).toMatchObject({totalAmount:8000,csvAmount:5000,csvPayeeCount:1});
    const e=await exp(b.json.data.id,b.json.data.version);expect(e.status).toBe(200);
    const response=await makeApp().request('http://localhost'+e.json.data.downloadUrl);expect(response.status).toBe(200);
    const csv=await response.text();expect(csv).toContain('ﾀﾅｶ');expect(csv).not.toContain('ｻﾄｳ');expect(csv).not.toContain('7654321');
  });

  it('CSVの取り直し中に削除が確定したら、読取時の版で止める',async()=>{
    const c=await close();const b=await mk(c);expect((await exp(b.json.data.id,1)).status).toBe(200);r2.objects.clear();
    let release!:()=>void;let started!:()=>void;
    const ready=new Promise<void>(resolve=>{started=resolve});const gate=new Promise<void>(resolve=>{release=resolve});
    const put=r2.bucket.put;r2.bucket.put=async(...args)=>{started();await gate;return put(...args)};
    const exporting=exp(b.json.data.id,1);await ready;expect((await del()).deleted).toBe(true);release();
    expect((await exporting).status).toBe(409);expect([...r2.objects.keys()].filter(key=>key.endsWith('.csv'))).toEqual([]);
  });

  it.each(['received','paid','failed','returned'])('明細がなくても名前の控えを同じ削除で残し、通知は増やさない %s',async state=>{
    const c=await close();const b=await mk(c);const e=await exp(b.json.data.id,1);expect(e.status).toBe(200);
    if(state==='received')expect((await makeApp().request('http://localhost'+e.json.data.downloadUrl)).status).toBe(200);
    else {
      const line=all(`SELECT id FROM affiliate_settlement_lines WHERE settlement_id='${c.settlementId}' AND affiliate_id='aff-del'`)[0];
      sqlite.raw.prepare("INSERT INTO affiliate_payout_results(id,batch_id,affiliate_id,settlement_line_id,paid_amount_minor,result,imported_by,imported_at) VALUES('no-statement-result',?,'aff-del',?,?,?,?,?)").run(b.json.data.id,line.id,state==='paid'?3000:0,state,STAFF.id,'2026-10-01');
    }
    const notices=all('SELECT COUNT(*) AS n FROM outbound_send_requests');
    let armed=false;const faultyBucket={...bucket(),delete:async(k:any)=>{await bucket().delete(k);armed=true;}};
    const bad=new Proxy(db,{get(t,p,r){if(p==='batch')return async(stmts:D1PreparedStatement[])=>{if(armed&&stmts.length>5)throw new Error('injected failure');return t.batch(stmts)};return Reflect.get(t,p,r)}});
    expect((await del(faultyBucket,bad)).status).toBe(503);expect(all('SELECT * FROM affiliate_statements')).toEqual([]);
    expect(all("SELECT id FROM friends WHERE id='f-del'")).toHaveLength(1);
    expect((await del()).deleted).toBe(true);
    const records=all("SELECT * FROM affiliate_statements WHERE affiliate_id='aff-del'");expect(records).toHaveLength(1);
    const snapshot=JSON.parse(records[0].snapshot_json);expect(snapshot).toMatchObject({affiliateName:'佐藤花子',totalAmount:3000});
    expect(records[0].pdf_object_key).toBe('');expect(all('SELECT COUNT(*) AS n FROM outbound_send_requests')).toEqual(notices);
    const current=await getClosedAccountSettlement(db,P);expect(current?.affiliates.find(row=>row.affiliateId==='aff-del')?.statementPreparing).not.toBe(true);
    expect((await del()).replayed).toBe(true);expect(all("SELECT * FROM affiliate_statements WHERE affiliate_id='aff-del'")).toHaveLength(1);
    const issued=await stm(c,'aff-del','open-retained');expect([200,201]).toContain(issued.status);
    const stored=all("SELECT pdf_object_key FROM affiliate_statements WHERE affiliate_id='aff-del'")[0];
    expect(stored.pdf_object_key).not.toBe('');expect(r2.objects.has(stored.pdf_object_key)).toBe(true);
    expect(new TextDecoder().decode(r2.objects.get(stored.pdf_object_key)!.bytes)).toContain('4f5085e482b15b50');
    expect(issued.json.notificationStatus).toBe('skipped');
    const reopened=await getClosedAccountSettlement(db,P);
    expect(reopened?.affiliates.find(row=>row.affiliateId==='aff-del')?.statementNotificationStatus).toBe('skipped');
  });

  it('紹介者の行がなくなった古いCSVを再利用せず、残った人で作り直す',async()=>{
    const c=await close();const b=await mk(c);expect((await exp(b.json.data.id,1)).status).toBe(200);
    const oldKey=[...r2.objects.keys()].find(key=>key.endsWith('.csv'))!;
    sqlite.raw.pragma('foreign_keys=OFF');sqlite.raw.exec("UPDATE affiliate_settlement_lines SET affiliate_id_history='aff-del',affiliate_id=NULL WHERE affiliate_id='aff-del'; DELETE FROM affiliate_bank_profiles WHERE affiliate_id='aff-del'; DELETE FROM affiliates WHERE id='aff-del'");sqlite.raw.pragma('foreign_keys=ON');
    const e=await exp(b.json.data.id,2,'replace-legacy');expect(e.status).toBe(200);expect(r2.objects.has(oldKey)).toBe(false);
    const response=await makeApp().request('http://localhost'+e.json.data.downloadUrl);expect(response.status).toBe(200);
    const csv=await response.text();expect(csv).toContain('ﾀﾅｶ');expect(csv).not.toContain('ｻﾄｳ');expect(csv).not.toContain('7654321');
  });

  it.each([{paid:1000,failed:false},{paid:3000,failed:true},{paid:1000,failed:true}])('支払結果が混じる場合は全額の支払と未確認の残額を区別する %j',async({paid,failed})=>{
    const c=await close();const b=await mk(c);const e=await exp(b.json.data.id,1);expect(e.status).toBe(200);
    expect((await makeApp().request('http://localhost'+e.json.data.downloadUrl)).status).toBe(200);
    const line=all(`SELECT id FROM affiliate_settlement_lines WHERE settlement_id='${c.settlementId}' AND affiliate_id='aff-del'`)[0];
    const insert=sqlite.raw.prepare("INSERT INTO affiliate_payout_results(id,batch_id,affiliate_id,settlement_line_id,paid_amount_minor,result,imported_by,imported_at) VALUES(?,?,'aff-del',?,?,?,?,?)");
    insert.run('partial-paid',b.json.data.id,line.id,paid,'paid',STAFF.id,'2026-10-01');
    if(failed)insert.run('partial-failed',b.json.data.id,line.id,0,'failed',STAFF.id,'2026-10-01');
    const {customerDeletionPaymentWarning}=await import('../services/customer-deletion-payment-warning.js');
    const warning=await customerDeletionPaymentWarning(db,'f-del',ACCOUNT_ID);expect(warning.amount).toBe(0);
    expect('receivedAmount' in warning ? warning.receivedAmount : 0).toBe(3000-paid);
    expect((await del()).deleted).toBe(true);const current=await getClosedAccountSettlement(db,P);
    expect(current?.affiliates.find(row=>row.affiliateId==='aff-del')?.payoutStatus).toBe(paid===3000?'paid':'received');
    expect(current?.batch?.failedDeletedAmount).toBe(0);expect(current?.batch?.receivedDeletedAmount).toBe(paid===3000?0:3000);
    expect(current?.totalAmount).toBe(8000);
  });
  const cases=['created','exported','received','paid','failed','returned'].flatMap(state=>[false,true].flatMap(everyone=>['success','failure','retry'].map(outcome=>({state,everyone,outcome}))));
  it.each(cases)('$state / 全員=$everyone / $outcome / 締め2つ',async({state,everyone,outcome})=>{
    sqlite.raw.exec(`INSERT INTO conversion_events(id,conversion_point_id,friend_id,affiliate_id,attributed_ref_code,approval_status,value_snapshot,tenant_id,created_at)
      SELECT id || '-next',conversion_point_id,friend_id,affiliate_id,attributed_ref_code,'pending',value_snapshot,tenant_id,'2026-09-10T00:00:00.000Z' FROM conversion_events;`);
    for(const id of ['ce-live-next','ce-del-next'])await setConversionApproval(db,id,'approved');
    sqlite.raw.exec("UPDATE conversion_events SET approved_at='2026-09-12T00:00:00.000Z' WHERE id LIKE '%-next'");
    const periods=[P,{...P,periodFrom:'2026-09-01T00:00:00.000Z',periodTo:'2026-09-30T23:59:59.000Z'}];
    const settlements=[];const batches=[];
    for(let i=0;i<2;i++){
      const c=await close(periods[i],'close-'+i);expect(c.totalAmount).toBe(8000);settlements.push(c);
      expect((await stm(c,'aff-del','statement-'+i)).status).toBe(201);
      const b=await mk(c,'batch-'+i);expect(b.status).toBe(201);batches.push(b.json.data.id);
      if(state!=='created'){
        const e=await exp(b.json.data.id,1,'export-'+i);expect(e.status).toBe(200);
        if(['received','paid','failed','returned'].includes(state))expect((await makeApp().request('http://localhost'+e.json.data.downloadUrl)).status).toBe(200);
        if(['paid','failed','returned'].includes(state)){
          const line=all(`SELECT id FROM affiliate_settlement_lines WHERE settlement_id='${c.settlementId}' AND affiliate_id='aff-del'`)[0];
          sqlite.raw.prepare("INSERT INTO affiliate_payout_results(id,batch_id,affiliate_id,settlement_line_id,paid_amount_minor,result,imported_by,imported_at) VALUES(?,?,'aff-del',?,?,?,?,?)").run('result-'+i,b.json.data.id,line.id,state==='paid'?3000:0,state,STAFF.id,'2026-10-01');
          sqlite.raw.prepare("UPDATE affiliate_payout_batches SET state='imported' WHERE id=?").run(b.json.data.id);
        }
      }
    }
    const ids=everyone?['f-del','f-live']:['f-del'];
    if(outcome!=='success'){
      let armed=false;const faultyBucket={...bucket(),delete:async(k:any)=>{await bucket().delete(k);armed=true;}};let failed=false;const bad=new Proxy(db,{get(t,p,r){if(p==='batch')return async(x:any[])=>{if(armed&&x.length>5&&!failed){failed=true;throw new Error('injected failure');}return t.batch(x);};return Reflect.get(t,p,r);}});
      const failure=await del(faultyBucket,bad);expect(failure,JSON.stringify(failure)).toMatchObject({status:503});expect(failed).toBe(true);
      // 失敗して停止した削除は書き出しを妨げず、再試行で新しいCSVも消す。
      if(state!=='created'){
        const e=await exp(batches[0],1,'export-0');expect(e.status).toBe(200);
        expect((await makeApp().request('http://localhost'+e.json.data.downloadUrl)).status).toBe(200);
      }
    }
    for(const friend of ids)expect((await del(bucket(),db,friend)).deleted).toBe(true);
    if(outcome==='retry')expect((await del()).replayed).toBe(true);
    if(everyone)expect([...r2.objects.keys()].filter(key=>key.endsWith('.csv'))).toEqual([]);
    for(let i=0;i<2;i++){
      const c=await getClosedAccountSettlement(db,periods[i]);expect(c?.totalAmount).toBe(8000);
      expect(c!.batch!.totalAmount+(c!.batch!.excludedDeletedAmount??0)).toBe(8000);
      expect(c!.batch!.csvPayeeCount).toBe(everyone?0:1);expect(c!.batch!.csvAmount).toBe(everyone?0:5000);
      const st=all(`SELECT snapshot_json FROM affiliate_statements WHERE settlement_id='${settlements[i].settlementId}' AND affiliate_id='aff-del'`)[0];
      const possiblyReceived=['received','paid','failed','returned'].includes(state) || (state==='exported' && outcome!=='success' && i===0);
      expect(JSON.parse(st.snapshot_json).affiliateName).toBe(possiblyReceived?'佐藤花子':'');
      expect(c?.affiliates.find(row=>row.affiliateId==='aff-del')?.payoutStatus).toBe(state==='paid'?'paid':['failed','returned'].includes(state)?'failed':possiblyReceived?'received':undefined);
      const rows=all(`SELECT * FROM affiliate_payout_batch_lines WHERE batch_id='${batches[i]}' AND affiliate_id='aff-del'`);
      for(const row of rows){expect(row.account_holder_name).toBe('');expect(row.account_number_encrypted).toBe('');expect(row.account_last4).toBe('');}
      expect(rows.length).toBe(possiblyReceived ? 1 : 0);
      expect(all("SELECT * FROM affiliate_bank_profiles WHERE affiliate_id='aff-del'")).toEqual([]);
      if(!everyone){
        const e=await exp(batches[i],c!.batch!.version,'rebuild-'+i);expect(e.status).toBe(200);
        const response=await makeApp().request('http://localhost'+e.json.data.downloadUrl);expect(response.status).toBe(200);
        const csv=await response.text();expect(csv).toContain('ﾀﾅｶ');expect(csv).not.toContain('ｻﾄｳ');expect(csv).not.toContain('7654321');
      }
    }
  });
  it.each([false,true])('DB記録失敗のCSVを削除で残さない・押し直し=%s',async(retry)=>{
    const c=await close();const b=await mk(c);const puts:string[]=[];const put=r2.bucket.put;
    r2.bucket.put=async(...args)=>{puts.push(args[0]);return put(...args);};
    sqlite.raw.exec(`CREATE TRIGGER fail_csv_record BEFORE UPDATE OF export_object_key ON affiliate_payout_batches WHEN NEW.export_object_key IS NOT NULL BEGIN SELECT RAISE(ABORT,'injected export record failure'); END;`);
    const first=await exp(b.json.data.id,1);expect(first.status).toBe(500);
    expect([...r2.objects.keys()].filter(key=>key.endsWith('.csv'))).toEqual([]);
    sqlite.raw.exec('DROP TRIGGER fail_csv_record');
    if(retry){expect((await exp(b.json.data.id,1)).status).toBe(200);expect(puts[1]).toBe(puts[0]);}
    // 旧版が記録せずに残したCSVも消去対象とする。
    await r2.bucket.put(`affiliate-payouts/${ACCOUNT_ID}/${b.json.data.id}-old-uuid.csv`,'old account data');
    expect((await del()).deleted).toBe(true);
    expect([...r2.objects.keys()].filter(key=>key.endsWith('.csv'))).toEqual([]);
  });

  it('DBは保存済みで返事だけ失った時はCSVを消さず受け取れる',async()=>{
    const c=await close();const b=await mk(c);const original=db;let lost=false;
    db=new Proxy(db,{get(target,key,receiver){if(key==='batch')return async(statements:any[])=>{const result=await target.batch(statements);if(!lost&&all("SELECT export_object_key FROM affiliate_payout_batches WHERE export_object_key IS NOT NULL").length){lost=true;throw new Error('lost commit acknowledgement');}return result;};return Reflect.get(target,key,receiver);}});
    expect((await exp(b.json.data.id,1)).status).toBe(500);expect(lost).toBe(true);
    const key=all('SELECT export_object_key FROM affiliate_payout_batches')[0].export_object_key;expect(r2.objects.has(key)).toBe(true);
    db=original;const replay=await exp(b.json.data.id,1);expect(replay.status).toBe(200);
    expect((await makeApp().request('http://localhost'+replay.json.data.downloadUrl)).status).toBe(200);
  });

  it('会社の退会で記録の無いCSVも消し、別店舗を残す',async()=>{
    const c=await close();const b=await mk(c);
    const key=`affiliate-payouts/${ACCOUNT_ID}/${b.json.data.id}-legacy.csv`;
    await r2.bucket.put(key,'orphan account');const other='affiliate-payouts/other/other-batch.csv';await r2.bucket.put(other,'other');
    sqlite.raw.prepare("UPDATE tenants SET plan_status='canceled',retention_anchor_at='2026-01-01T00:00:00.000Z' WHERE id=?").run(TENANT_ID);
    const {processTenantDataPurge}=await import('../services/tenant-data-purge.js');
    for(let i=0;i<12;i++) await processTenantDataPurge({DB:db,IMAGES:bucket() as never},{now:'2027-06-01T00:00:00.000Z'});
    expect(r2.objects.has(key)).toBe(false);expect(r2.objects.has(other)).toBe(true);
  });

  it('同じCSVを同時に作っても、先に記録できたファイルを消さない',async()=>{
    const c=await close();const b=await mk(c);let release!:()=>void;let entered!:()=>void;
    const gate=new Promise<void>(resolve=>release=resolve),started=new Promise<void>(resolve=>entered=resolve);
    const put=r2.bucket.put;let waiting=true;
    r2.bucket.put=async(...args)=>{await put(...args);if(waiting){waiting=false;entered();await gate;}};
    const first=exp(b.json.data.id,1,'parallel-first');await started;
    const second=await exp(b.json.data.id,1,'parallel-second');release();const late=await first;
    expect(second.status).toBe(200);expect(late.status).toBe(409);
    const response=await makeApp().request('http://localhost'+second.json.data.downloadUrl);expect(response.status).toBe(200);
  });

  it('送金対象の削除と報酬の相殺を区別して断る',async()=>{
    const c=await close();const b=await mk(c);expect((await del()).deleted).toBe(true);expect((await del(bucket(),db,'f-live')).deleted).toBe(true);
    const current=await getClosedAccountSettlement(db,P);const e=await exp(b.json.data.id,current!.batch!.version,'empty-recipients');
    expect(e.status).toBe(409);expect(e.json.error).toContain('削除済み');expect(e.json.error).not.toContain('全員が');
  });

});
