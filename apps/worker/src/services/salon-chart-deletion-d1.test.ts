import { readFileSync } from 'node:fs';
import { Miniflare } from 'miniflare';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { moveHandoverFriend } from './account-handover-move.js';
import { processPersonalDataRetention, RETENTION_POLICY_KEY } from './personal-data-retention.js';
import { processTenantDataPurge } from './tenant-data-purge.js';
import { deleteCustomerData, friendDeletionCondition } from './customer-data-deletion.js';
import { customerRewardConditions } from './customer-reward-preservation.js';
import { rollbackHandover, SALON_VISIT_CHART_CREATE_ACTION, salonChartAuditStatement, tenantScopeConditionFor, RETENTION_TABLES } from '@line-crm/db';
let mf: Miniflare;
let native: Awaited<ReturnType<Miniflare['getD1Database']>>;
let sequence = 0;
let anonymizeSql = "";
let objects: Set<string>;
let friendId: string, submissionId: string, scanId: string, fileId: string;
let remove: ReturnType<typeof vi.fn<(keys: string | string[]) => Promise<void>>>;
const db = () => new Proxy(native, {
  get(target, key) {
    if (key === 'prepare') return (sql: string) => {
      if(sql.startsWith('UPDATE audit_events SET source_id=NULL')) anonymizeSql=sql;
      const statement = target.prepare(sql);
      return new Proxy(statement, { get(stmt, member) {
        if (member === 'bind') return (...values: unknown[]) => {
          expect(values.length).toBeLessThan(100);
          return stmt.bind(...values);
        };
        const value=Reflect.get(stmt,member);
        return typeof value === 'function' ? value.bind(stmt) : value;
      }});
    };
    const value=Reflect.get(target,key);
    return typeof value === 'function' ? value.bind(target) : value;
  },
}) as unknown as D1Database;
const target = (kind: 'friend_data' | 'form_response') => ({ kind, id: kind === 'friend_data' ? friendId : submissionId,
  friendId, accountId: 'account', formId: 'form', lineUserId: `LINE-${friendId}` });
const env = () => ({ DB: db(), IMAGES: { delete: remove } });
const bucket = () => ({ delete: remove,
  list: async ({ prefix = '' }: R2ListOptions = {}) => ({ objects: [...objects].filter(key => key.startsWith(prefix)).map(key => ({ key })), truncated: false }),
}) as unknown as R2Bucket;

describe('サロンカルテのD1削除と監査', () => {
  beforeAll(async () => {
    mf = new Miniflare({ modules: true, script: 'export default { fetch() { return new Response("ok") } }', d1Databases: ['DB'] });
    native = await mf.getD1Database('DB');
    const sql = readFileSync(new URL('../../../../packages/db/bootstrap.sql', import.meta.url), 'utf8');
    // 実 D1 相当の既存試験と同じ正規化済み bootstrap 分割を使う。
    const statements = sql.split('\n').filter(line => !line.trimStart().startsWith('--')).reduce<string[]>((result, line) => {
      result[result.length - 1] += `\n${line}`;
      if (line.trimEnd().endsWith(';')) result.push('');
      return result;
    }, ['']).map(statement => statement.trim()).filter(Boolean);
    for (let offset = 0; offset < statements.length; offset += 50) await native.batch(statements.slice(offset, offset + 50).map(statement => native.prepare(statement)));
    await native.batch([
      native.prepare("INSERT INTO line_accounts(id,name,channel_id,channel_access_token,channel_secret) VALUES ('account','A','channel','token','secret')"),
      native.prepare("INSERT INTO friends(id,line_user_id,line_account_id) VALUES ('other','LINE-other','account')"),
      native.prepare("INSERT INTO forms(id,name,fields) VALUES ('form','F','[]')"),
    ]);
  }, 120_000);
  afterAll(async () => { await mf?.dispose(); });
  beforeEach(async () => {
    sequence++; friendId = `friend-${sequence}`; submissionId = `submission-${sequence}`; scanId = `scan-${sequence}`; fileId = `file-${sequence}`;
    objects=new Set([`private/${fileId}`]);
    remove = vi.fn(async (keys: string | string[]) => { for (const key of Array.isArray(keys) ? keys : [keys]) objects.delete(key); });
    await native.batch([
      native.prepare('INSERT INTO friends(id,line_user_id,line_account_id) VALUES (?,?,?)').bind(friendId, `LINE-${friendId}`, 'account'),
      native.prepare('INSERT INTO form_submissions(id,form_id,friend_id,data) VALUES (?,?,?,?)').bind(submissionId, 'form', friendId, '{"private":"customer body"}'),
      native.prepare('INSERT INTO media_file_scans(id,line_account_id,subject_kind,subject_id,filename,mime_type,size_bytes,status) VALUES (?,?,?,?,?,?,?,?)').bind(scanId, 'account', 'form_file', `private/${fileId}`, 'private-name.pdf', 'application/pdf', 10, 'clean'),
      native.prepare('INSERT INTO form_submission_files(id,line_account_id,form_id,block_id,friend_id,submission_id,file_kind,side,r2_key,filename,mime_type,size_bytes,scan_id,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)').bind(fileId, 'account', 'form', 'block', friendId, submissionId, 'identity', 'single', `private/${fileId}`, 'private-name.pdf', 'application/pdf', 10, scanId, 'now'),
    ]);
  });

  async function photo(status = 'active', expires = '2000-01-01') {
    await native.prepare("INSERT INTO media_file_scans(id,line_account_id,subject_kind,subject_id,filename,mime_type,size_bytes,status) VALUES (?,'account','generic_image',?,'private.jpg','image/jpeg',10,'clean')").bind('salon-'+scanId,`private/salon-charts/${friendId}`).run();
    await native.prepare("INSERT INTO salon_friend_chart_notes(friend_id,line_account_id,caution_note) VALUES (?,'account','Sensitive caution')").bind(friendId).run();
    await native.prepare("INSERT INTO salon_visit_charts(id,line_account_id,friend_id,visit_date,treatment_summary,lifecycle_status) VALUES (?,'account',?,'2027-01-01','Sensitive treatment','archived')").bind('chart-'+friendId,friendId).run();
    await native.prepare("INSERT INTO operation_request_receipts(action,actor_id,idempotency_key,request_hash,resource_id,created_at) VALUES (?,'owner',?,'hash',?,'now')").bind(SALON_VISIT_CHART_CREATE_ACTION,friendId,'chart-'+friendId).run();
    await native.prepare("INSERT INTO salon_visit_chart_photos(id,line_account_id,friend_id,r2_key,filename,mime_type,size_bytes,scan_id,purge_status,upload_expires_at) VALUES (?,'account',?,?,'private.jpg','image/jpeg',10,?,?,?)").bind(`photo-${friendId}`,friendId,`private/salon-charts/${friendId}`,'salon-'+scanId,status,expires).run();
    objects.add(`private/salon-charts/${friendId}`);
  }
  function audit() {
    return salonChartAuditStatement(db(), {friendId,lineAccountId:'account', category:'business', action:'salon_chart.view',targetId:`chart-${friendId}`, targetKind:'salon_visit_chart', after:{friendId,chartId:`chart-${friendId}`,formulaNote:'秘密の薬剤',filename:'秘密.jpg'}}).run();
  }

  async function handover(from: string, to: string) {
    const id=friendId+from+to;
    await native.prepare("INSERT OR IGNORE INTO line_accounts(id,name,channel_id,channel_access_token,channel_secret,tenant_id) SELECT ?,'Synthetic',?,'unused','unused',tenant_id FROM line_accounts WHERE id=?").bind(to,to,from).run();
    await native.prepare("INSERT INTO account_handovers(id,from_account_id,to_account_id,code,code_expires_at,status,created_at) VALUES (?,?,?,?,'2999-01-01','executing','2026-12-30')").bind(id,from,to,id).run();
    expect(await moveHandoverFriend(db(),{handoverId:id,friendId,fromAccountId:from,toAccountId:to,targetFriendId:null})).toBe(true);
  }
  it('注意は店ごとに作成・CAS更新でき、同店の重複は拒む',async()=>{
    await photo();
    await handover('account','notes-'+friendId);
    await native.prepare("INSERT INTO salon_friend_chart_notes(friend_id,line_account_id,caution_note,is_attention,lock_version) SELECT ?,?,'new',1,1 WHERE EXISTS(SELECT 1 FROM friends WHERE id=? AND line_account_id=?)").bind(friendId,'notes-'+friendId,friendId,'notes-'+friendId).run();
    await expect(native.prepare("INSERT INTO salon_friend_chart_notes(friend_id,line_account_id) VALUES (?,?)").bind(friendId,'notes-'+friendId).run()).rejects.toThrow();
    const update=()=>native.prepare("UPDATE salon_friend_chart_notes SET caution_note='updated',lock_version=lock_version+1 WHERE friend_id=? AND line_account_id=? AND lock_version=1").bind(friendId,'notes-'+friendId).run();
    expect((await update()).meta.changes).toBe(1);
    expect((await update()).meta.changes).toBe(0);
    expect((await native.prepare('SELECT caution_note FROM salon_friend_chart_notes WHERE friend_id=? ORDER BY line_account_id').bind(friendId).all()).results).toEqual([{caution_note:'Sensitive caution'},{caution_note:'updated'}]);
    await deleteCustomerData(env(),{...target('friend_data'),accountId:'notes-'+friendId},'owner');
    expect(await native.prepare('SELECT * FROM salon_friend_chart_notes WHERE friend_id=?').bind(friendId).first()).toBeNull();
  },30000);
  it.each(['rollback','roundtrip','three'])('受取店の監査も%s後に匿名化する',async route=>{
    await photo(); await audit();
    const second='route-'+friendId;
    await handover('account',second);
    await salonChartAuditStatement(db(),{friendId,lineAccountId:second,category:'business',action:'salon_chart_note.view',targetId:friendId,after:{friendId}}).run();
    let current=second;
    if(route==='rollback') {
      await native.prepare("UPDATE account_handovers SET status='completed',completed_at=? WHERE id=?").bind(new Date().toISOString(),friendId+'account'+second).run();
      expect(await rollbackHandover(db(),friendId+'account'+second,{})).toMatchObject({ok:true,restoredCount:1});
      current='account';
    } else {
      current=route==='roundtrip'?'account':'third-'+friendId;
      await handover(second,current);
    }
    await deleteCustomerData(env(),{...target('friend_data'),accountId:current},'owner');
    expect(JSON.stringify((await native.prepare("SELECT source_id,target_id,before_json,after_json FROM audit_events WHERE action GLOB 'salon_chart*'").all()).results)).not.toContain(friendId);
  },30000);
  it('写真つきカルテの店と友だちを作成後に変えられない',async()=>{
    await photo();
    await native.prepare("INSERT INTO salon_visit_charts(id,line_account_id,friend_id,visit_date,treatment_summary) VALUES (?,'account',?,'2026-12-30','Synthetic')").bind('attached-'+friendId,friendId).run();
    await native.prepare('UPDATE salon_visit_chart_photos SET chart_id=? WHERE friend_id=?').bind('attached-'+friendId,friendId).run();
    await handover('account','immutable-'+friendId);
    await native.prepare("INSERT INTO friends(id,line_user_id,line_account_id) VALUES (?,?,'account')").bind('replacement-'+friendId,'replacement-'+friendId).run();
    for(const [column,value] of [['line_account_id','immutable-'+friendId],['friend_id','replacement-'+friendId]]) {
      await expect(native.prepare(`UPDATE salon_visit_charts SET ${column}=? WHERE id=?`).bind(value,'attached-'+friendId).run()).rejects.toThrow('salon_visit_chart_scope_invalid');
    }
  });
  it.each([false,true])('複数回の引き継ぎ前監査をカルテ残存=%sでも匿名化する',async missing=>{
    await photo(); await audit();
    await handover('account','moved-'+friendId);
    await salonChartAuditStatement(db(),{friendId,lineAccountId:'moved-'+friendId,category:'business',action:'salon_chart.view',targetId:friendId,after:{friendId}}).run();
    await handover('moved-'+friendId,'final-'+friendId);
    if(missing) await native.prepare('DELETE FROM salon_visit_charts WHERE friend_id=?').bind(friendId).run();
    await deleteCustomerData(env(),{...target('friend_data'),accountId:'final-'+friendId},'owner');
    const plan=await native.prepare('EXPLAIN QUERY PLAN '+anonymizeSql).bind('final-'+friendId,friendId).all();
    expect(JSON.stringify(plan.results)).toContain('SEARCH audit_events');
    expect(JSON.stringify(plan.results)).not.toContain('SCAN audit_events');
    const rows=await native.prepare("SELECT target_id,before_json,after_json FROM audit_events WHERE action GLOB 'salon_chart*'").all();
    expect(JSON.stringify(rows.results)).not.toContain(friendId);
    expect(objects.size).toBe(0);
  },30000);
  it('監査匿名化の読む行数を同店の無関係な2万件で計測する',async()=>{
    await photo(); await audit();
    await deleteCustomerData(env(),target('friend_data'),'owner');
    await native.prepare("INSERT INTO friends(id,line_user_id,line_account_id) VALUES (?,?,'account')").bind(friendId,'LINE-'+friendId).run();
    await native.prepare("INSERT INTO salon_friend_chart_notes(friend_id,line_account_id) VALUES (?,'account')").bind(friendId).run();
    const empty=await native.prepare(anonymizeSql).bind('account',friendId).run();
    await native.prepare("WITH RECURSIVE n(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM n WHERE x<20000) INSERT INTO audit_events(id,tenant_id,line_account_id,category,action,result) SELECT 'perf-audit-'||x,'synthetic','account','business','unrelated','success' FROM n").run();
    const full=await native.prepare(anonymizeSql).bind('account',friendId).run();
    expect(full.meta.rows_read).toBeLessThan(Number(empty.meta.rows_read)+30000);
    process.stdout.write(JSON.stringify({auditRedactionRowsRead:{empty:empty.meta.rows_read,full:full.meta.rows_read}})+'\n');
  },30000);
  it('引き継ぎ後も注意更新・担当削除・予約削除・保管・写真掃除が通る',async()=>{
    await photo();
    await native.prepare("INSERT INTO staff_members(id,name,role,api_key) VALUES (?,'Synthetic','staff',?)").bind(friendId,friendId).run();
    await native.prepare('UPDATE salon_friend_chart_notes SET updated_by_staff_id=? WHERE friend_id=?').bind(friendId,friendId).run();
    await native.prepare('UPDATE salon_visit_charts SET created_by_staff_id=?1,updated_by_staff_id=?1,archived_by_staff_id=?1 WHERE friend_id=?2').bind(friendId,friendId).run();
    await native.prepare('DELETE FROM salon_visit_chart_photos WHERE friend_id=?').bind(friendId).run();
    await native.prepare("INSERT INTO salon_visit_chart_photos(id,line_account_id,friend_id,r2_key,filename,mime_type,size_bytes,scan_id,purge_status,uploaded_by_staff_id) VALUES (?,'account',? ,?,'x.jpg','image/jpeg',1,?,'active',?)").bind('photo-'+friendId,friendId,'private/salon-charts/'+friendId,'salon-'+scanId,friendId).run();
    await native.prepare("INSERT INTO staff(id,line_account_id,name,display_name) VALUES (?,'account','Synthetic','Synthetic')").bind('staff-'+friendId).run();
    await native.prepare("INSERT OR IGNORE INTO menus(id,line_account_id,name,duration_minutes,base_price) VALUES ('handover-menu','account','Synthetic',30,0)").run();
    await native.prepare("INSERT INTO bookings(id,line_account_id,friend_id,staff_id,menu_id,starts_at,ends_at,block_ends_at,status,price_at_booking,requested_at) VALUES (?,'account',?,?,'handover-menu','2030-01-01','2030-01-02','2030-01-02','completed',0,'2030-01-01')").bind('booking-'+friendId,friendId,'staff-'+friendId).run();
    await native.prepare("INSERT INTO salon_visit_charts(id,line_account_id,friend_id,booking_id,staff_id,visit_date,treatment_summary) VALUES (?,'account',?,?,?,'2026-12-30','Synthetic')").bind('active-'+friendId,friendId,'booking-'+friendId,'staff-'+friendId).run();
    await native.prepare('UPDATE salon_visit_chart_photos SET chart_id=? WHERE friend_id=?').bind('active-'+friendId,friendId).run();
    await handover('account','moved-'+friendId);
    await native.prepare('DELETE FROM bookings WHERE id=?').bind('booking-'+friendId).run();
    await native.prepare('DELETE FROM staff WHERE id=?').bind('staff-'+friendId).run();
    await native.prepare('DELETE FROM staff_members WHERE id=?').bind(friendId).run();
    await native.batch([
      native.prepare("UPDATE salon_visit_charts SET lifecycle_status='archiving' WHERE id=?").bind('active-'+friendId),
      native.prepare("UPDATE salon_visit_chart_photos SET purge_status='deleting' WHERE friend_id=?").bind(friendId),
    ]);
    await native.prepare("UPDATE salon_visit_charts SET lifecycle_status='archived' WHERE id=?").bind('active-'+friendId).run();
    await native.prepare('DELETE FROM staff_members WHERE id=?').bind(friendId).run();
    await native.prepare("UPDATE salon_friend_chart_notes SET caution_note='changed' WHERE friend_id=?").bind(friendId).run();
    await native.prepare("UPDATE salon_visit_charts SET booking_id=NULL,staff_id=NULL WHERE friend_id=?").bind(friendId).run();
    await native.prepare("UPDATE salon_visit_chart_photos SET purge_status='deleting' WHERE friend_id=?").bind(friendId).run();
    await native.prepare("UPDATE salon_visit_chart_photos SET purge_status='purged',deleted_at='2026-12-30' WHERE friend_id=?").bind(friendId).run();
    await deleteCustomerData(env(),{...target('friend_data'),accountId:'moved-'+friendId},'owner');
    expect(objects.size).toBe(0);
  },30000);

  it('外部キー索引で別店の各2万件による予約削除の全走査を防ぐ',async()=>{
    for(const [table,column] of [['salon_visit_charts','friend_id'],['salon_visit_charts','booking_id'],['salon_visit_chart_photos','friend_id'],['salon_visit_chart_photos','scan_id'],['salon_visit_chart_photos','chart_id']]) {
      const plan=await native.prepare(`EXPLAIN QUERY PLAN SELECT rowid FROM ${table} WHERE ${column}=?`).bind('absent').all();
      expect(JSON.stringify(plan.results)).toContain('SEARCH');
    }
    await native.prepare("INSERT OR IGNORE INTO staff(id,line_account_id,name,display_name) VALUES ('perf-staff','account','Synthetic','Synthetic')").run();
    await native.prepare("INSERT OR IGNORE INTO menus(id,line_account_id,name,duration_minutes,base_price) VALUES ('perf-menu','account','Synthetic',30,0)").run();
    const booking=()=>native.prepare("INSERT INTO bookings(id,line_account_id,friend_id,staff_id,menu_id,starts_at,ends_at,block_ends_at,status,price_at_booking,requested_at) VALUES (?,'account',?,'perf-staff','perf-menu','2030-01-01','2030-01-02','2030-01-02','completed',0,'2030-01-01')").bind('perf-'+friendId,friendId).run();
    const staffDelete=async()=>{
      await native.prepare("INSERT INTO staff_members(id,name,role,api_key) VALUES (?,'Synthetic','staff',?)").bind('perf-member-'+friendId,'perf-member-'+friendId).run();
      return native.prepare('DELETE FROM staff_members WHERE id=?').bind('perf-member-'+friendId).run();
    };
    const treatmentStaffDelete=async()=>{
      await native.prepare("INSERT INTO staff(id,line_account_id,name,display_name) VALUES (?,'account','Synthetic','Synthetic')").bind('perf-treatment-'+friendId).run();
      return native.prepare('DELETE FROM staff WHERE id=?').bind('perf-treatment-'+friendId).run();
    };
    const treatmentStaffEmpty=await treatmentStaffDelete();
    const staffEmpty=await staffDelete();
    await booking();
    const empty=await native.prepare('DELETE FROM bookings WHERE id=?').bind('perf-'+friendId).run();
    await native.prepare("INSERT OR IGNORE INTO line_accounts(id,name,channel_id,channel_access_token,channel_secret) VALUES ('perf-other','Synthetic','perf-other','unused','unused')").run();
    await native.prepare("INSERT OR IGNORE INTO friends(id,line_user_id,line_account_id) VALUES ('perf-other','perf-other','perf-other')").run();
    await native.prepare("INSERT INTO media_file_scans(id,line_account_id,subject_kind,subject_id,filename,mime_type,size_bytes,status) VALUES ('perf-scan','perf-other','generic_image','perf','x.jpg','image/jpeg',1,'clean')").run();
    await native.prepare("WITH RECURSIVE n(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM n WHERE x<20000) INSERT INTO salon_visit_charts(id,line_account_id,friend_id,visit_date,treatment_summary) SELECT 'perf-'||x,'perf-other','perf-other','2026-12-30','Synthetic' FROM n").run();
    await native.prepare("WITH RECURSIVE n(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM n WHERE x<20000) INSERT INTO salon_visit_chart_photos(id,line_account_id,friend_id,chart_id,r2_key,filename,mime_type,size_bytes,scan_id,purge_status) SELECT 'perf-'||x,'perf-other','perf-other','perf-'||x,'perf-key-'||x,'x.jpg','image/jpeg',1,'perf-scan','active' FROM n").run();
    const treatmentStaffFull=await treatmentStaffDelete();
    expect(treatmentStaffFull.meta.rows_read).toBeLessThanOrEqual(Number(treatmentStaffEmpty.meta.rows_read)+20);
    process.stdout.write(JSON.stringify({treatmentStaffDeleteRowsRead:{empty:treatmentStaffEmpty.meta.rows_read,full:treatmentStaffFull.meta.rows_read}})+'\n');
    const staffFull=await staffDelete();
    expect(staffFull.meta.rows_read).toBeLessThanOrEqual(Number(staffEmpty.meta.rows_read)+20);
    process.stdout.write(JSON.stringify({staffDeleteRowsRead:{empty:staffEmpty.meta.rows_read,full:staffFull.meta.rows_read}})+'\n');
    await booking();
    const full=await native.prepare('DELETE FROM bookings WHERE id=?').bind('perf-'+friendId).run();
    expect(full.meta.rows_read).toBeLessThanOrEqual(Number(empty.meta.rows_read)+20);
    process.stdout.write(JSON.stringify({bookingDeleteRowsRead:{empty:empty.meta.rows_read,full:full.meta.rows_read}})+'\n');
  },60000);
  it.each(['active','deleting','purged','uploading'])('写真の%s状態をR2失敗後も再開して完全消去する', async status => {
    await photo(status); await audit();
    remove.mockRejectedValueOnce(new Error('unavailable'));
    await expect(deleteCustomerData(env(),target('friend_data'),'owner')).rejects.toMatchObject({status:503});
    expect(await native.prepare('SELECT id FROM salon_visit_chart_photos WHERE friend_id=?').bind(friendId).first()).toBeTruthy();
    await deleteCustomerData(env(),target('friend_data'),'owner');
    expect(objects.size).toBe(0);
    for (const table of ['salon_friend_chart_notes','salon_visit_charts','salon_visit_chart_photos']) expect(await native.prepare(`SELECT * FROM ${table} WHERE friend_id=?`).bind(friendId).first()).toBeNull();
    expect(await native.prepare('SELECT id FROM media_file_scans WHERE id=?').bind('salon-'+scanId).first()).toBeNull();
    expect(await native.prepare('SELECT * FROM operation_request_receipts WHERE resource_id=?').bind('chart-'+friendId).first()).toBeNull();
    await audit();
    const rows=await native.prepare("SELECT target_id,source_id,before_json,after_json FROM audit_events WHERE action='salon_chart.view'").all();
    expect(JSON.stringify(rows)).not.toContain(friendId);
    expect(JSON.stringify(rows)).not.toMatch(/秘密/);
  },30000);

  it('同じ閲覧枠だけを集約し、拒否と公開範囲の緩和を記録する',async()=>{
    const input={friendId,lineAccountId:'account',category:'business' as const,action:'salon_chart.view',sourceKind:'salon_chart_view',sourceId:`account:actor:chart:${friendId}:2026123018`,targetId:friendId,after:{friendId,treatmentSummary:'Sensitive treatment'}};
    await salonChartAuditStatement(db(),input).run();
    await salonChartAuditStatement(db(),input).run();
    await salonChartAuditStatement(db(),{...input,result:'denied'}).run();
    await salonChartAuditStatement(db(),{...input,result:'denied'}).run();
    const rows=await native.prepare("SELECT source_id,risk_level,after_json FROM audit_events WHERE target_id=? AND action='salon_chart.view'").bind(friendId).all();
    expect(rows.results).toHaveLength(3);
    expect(rows.results.filter(row=>row.source_id===null)).toHaveLength(2);
    expect(JSON.stringify(rows.results)).not.toContain('Sensitive treatment');
    await salonChartAuditStatement(db(),{...input,action:'salon_chart.update',sourceKind:null,sourceId:null,before:{visibilityScope:'assigned_and_managers'},after:{friendId,visibilityScope:'all_staff'}}).run();
    expect(await native.prepare("SELECT risk_level FROM audit_events WHERE target_id=? AND action='salon_chart.update'").bind(friendId).first()).toMatchObject({risk_level:'high'});
  });
  it('有効なアップロード予約は削除意図を残して待機し、期限後に再開する',async()=>{
    await photo('uploading','2999-01-01');
    await expect(deleteCustomerData(env(),target('friend_data'),'owner')).rejects.toMatchObject({status:503});
    expect(remove).not.toHaveBeenCalled();
    expect(await native.prepare("SELECT action FROM operation_audit WHERE friend_id=?").bind(friendId).first()).toMatchObject({action:'retryable'});
    await native.prepare("UPDATE salon_visit_chart_photos SET upload_expires_at='2000-01-01' WHERE friend_id=?").bind(friendId).run();
    await deleteCustomerData(env(),target('friend_data'),'owner');
  },30000);
  it('別店舗・不正日付・HEIC・所有列の上書き・未完了添付をDBで拒否する',async()=>{
    await expect(native.prepare("INSERT INTO salon_visit_charts(id,line_account_id,friend_id,visit_date,treatment_summary) VALUES ('bad','account',?,'2027-02-30','x')").bind(friendId).run()).rejects.toThrow();
    await photo();
    for(const assignment of ["r2_key='changed'","friend_id='other'","mime_type='image/heic'","purge_status='uploading'"]) await expect(native.prepare(`UPDATE salon_visit_chart_photos SET ${assignment} WHERE friend_id=?`).bind(friendId).run()).rejects.toThrow();
  });
  it('全顧客削除条件と保持条件をD1で実行し、bind上限を守る',async()=>{
    const relations=JSON.parse(readFileSync(new URL('./customer-data-relations.json',import.meta.url),'utf8'));
    const rewards=customerRewardConditions();
    for(const table of Object.keys(relations)) {
      // 報酬の表は消さずに残すので、削除の条件ではなく、残す行を選ぶ条件を実行する。
      const condition=rewards[table] ?? friendDeletionCondition(table);
      const count=condition.includes('?3')?3:condition.includes('?1')?1:0;
      expect(count).toBeLessThan(100);
      await native.prepare(`SELECT rowid FROM "${table}" WHERE ${condition}`).bind(...[friendId,'LINE-'+friendId,'account'].slice(0,count)).all();
    }
    for(const [table,policy] of Object.entries(RETENTION_TABLES)) if(policy.category==='purge') await native.prepare(`SELECT rowid FROM "${table}" WHERE ${tenantScopeConditionFor(table,"'absent'")}`).all();
  },60000);


  it('同店の他人の予約と別店舗の担当・注意欄を拒否する',async()=>{
    await native.prepare("INSERT OR IGNORE INTO line_accounts(id,name,channel_id,channel_access_token,channel_secret) VALUES ('scope-other','Synthetic','scope-other','unused','unused')").run();
    await native.prepare("INSERT OR IGNORE INTO staff(id,line_account_id,name,display_name) VALUES ('scope-staff','scope-other','Synthetic','Synthetic'),('local-staff','account','Synthetic','Synthetic')").run();
    await native.prepare("INSERT OR IGNORE INTO menus(id,line_account_id,name,duration_minutes,base_price) VALUES ('scope-menu','account','Synthetic',30,0)").run();
    await native.prepare("INSERT OR IGNORE INTO bookings(id,line_account_id,friend_id,staff_id,menu_id,starts_at,ends_at,block_ends_at,status,price_at_booking,requested_at) VALUES ('scope-booking','account','other','local-staff','scope-menu','2030-01-01','2030-01-02','2030-01-02','completed',0,'2030-01-01')").run();
    for(const [column,value] of [['booking_id','scope-booking'],['staff_id','scope-staff'],['line_account_id','scope-other']]) {
      const columns=column==='line_account_id'?'':'line_account_id,';
      const values=column==='line_account_id'?'':"'account',";
      await expect(native.prepare(`INSERT INTO salon_visit_charts(id,${columns}friend_id,visit_date,treatment_summary,${column}) VALUES (?,${values}?,'2027-01-01','Synthetic',?)`).bind('scope-'+friendId,friendId,value).run()).rejects.toThrow();
    }
    await native.prepare("INSERT INTO salon_visit_charts(id,line_account_id,friend_id,visit_date,treatment_summary) VALUES (?,'account',?,'2026-12-30','Synthetic')").bind('updates-'+friendId,friendId).run();
    for(const [column,value] of [['booking_id','scope-booking'],['staff_id','scope-staff'],['line_account_id','scope-other']]) {
      await expect(native.prepare(`UPDATE salon_visit_charts SET ${column}=? WHERE id=?`).bind(value,'updates-'+friendId).run()).rejects.toThrow();
    }
    await expect(native.prepare("INSERT INTO salon_friend_chart_notes(friend_id,line_account_id) VALUES (?,'scope-other')").bind(friendId).run()).rejects.toThrow();
    await native.prepare("INSERT INTO salon_friend_chart_notes(friend_id,line_account_id) VALUES (?,'account')").bind(friendId).run();
    await expect(native.prepare("UPDATE salon_friend_chart_notes SET line_account_id='scope-other' WHERE friend_id=?").bind(friendId).run()).rejects.toThrow();
  });
  it('添付後の移動と所有列の変更を拒み、担当者削除のNULL化だけを許す',async()=>{
    await native.prepare("INSERT INTO staff_members(id,name,role,api_key) VALUES (?, 'Synthetic','staff',?)").bind(friendId,friendId).run();
    for(const chart of ['one','two']) await native.prepare("INSERT INTO salon_visit_charts(id,line_account_id,friend_id,visit_date,treatment_summary) VALUES (?,'account',?,'2027-01-01','Synthetic')").bind(chart+friendId,friendId).run();
    await photo();
    await expect(native.prepare('UPDATE salon_visit_chart_photos SET uploaded_by_staff_id=? WHERE friend_id=?').bind(friendId,friendId).run()).rejects.toThrow();
    // 所有者は予約時だけ設定できる。
    await native.prepare('DELETE FROM salon_visit_chart_photos WHERE friend_id=?').bind(friendId).run();
    await native.prepare("INSERT INTO salon_visit_chart_photos(id,line_account_id,friend_id,r2_key,filename,mime_type,size_bytes,scan_id,purge_status,uploaded_by_staff_id) VALUES (?,'account',?,?,'private.jpg','image/jpeg',10,?,'active',?)").bind('photo-'+friendId,friendId,'private/'+friendId,'salon-'+scanId,friendId).run();
    await native.prepare('UPDATE salon_visit_chart_photos SET chart_id=? WHERE friend_id=?').bind('one'+friendId,friendId).run();
    for(const assignment of ["chart_id=NULL",`chart_id='two${friendId}'`,"scan_id='missing'", "uploaded_by_staff_id='missing'", "uploaded_by_staff_id=NULL", "line_account_id='missing'"]) await expect(native.prepare(`UPDATE salon_visit_chart_photos SET ${assignment} WHERE friend_id=?`).bind(friendId).run()).rejects.toThrow();
    await native.prepare('DELETE FROM staff_members WHERE id=?').bind(friendId).run();
    expect(await native.prepare('SELECT uploaded_by_staff_id FROM salon_visit_chart_photos WHERE friend_id=?').bind(friendId).first()).toMatchObject({uploaded_by_staff_id:null});
    await native.prepare("UPDATE salon_visit_chart_photos SET purge_status='deleting' WHERE friend_id=?").bind(friendId).run();
    await expect(native.prepare("UPDATE salon_visit_chart_photos SET purge_status='active' WHERE friend_id=?").bind(friendId).run()).rejects.toThrow();
  });
  it('ブロック後の期限削除でもアップロード待機後に写真と監査を消す',async()=>{
    await photo('uploading','2999-01-01');
    await handover('account','retention-'+friendId);
    await native.prepare("UPDATE friends SET is_following=0,last_unfollowed_at='2000-01-01' WHERE id=?").bind(friendId).run();
    await native.prepare("INSERT OR REPLACE INTO account_settings(line_account_id,key,value) VALUES (?, ?,?)").bind('retention-'+friendId,RETENTION_POLICY_KEY,JSON.stringify({enabled:true,hold:false,responseDays:3650,blockedFriendDays:30})).run();
    expect((await processPersonalDataRetention(env())).failed).toBeGreaterThan(0);
    await native.prepare("UPDATE salon_visit_chart_photos SET purge_status='deleting' WHERE friend_id=?").bind(friendId).run();
    expect((await processPersonalDataRetention(env())).deleted).toBeGreaterThan(0);
    expect(objects.size).toBe(0);
    await audit();
    for (const table of ['salon_friend_chart_notes','salon_visit_charts','salon_visit_chart_photos']) expect(await native.prepare(`SELECT * FROM ${table} WHERE friend_id=?`).bind(friendId).first()).toBeNull();
    expect(await native.prepare('SELECT id FROM media_file_scans WHERE id=?').bind('salon-'+scanId).first()).toBeNull();
  },30000);

  it.each(['salon_chart.view','salon_chart.update','salon_chart_note.view','salon_chart_photo.view','salon_chart.archive'])('退会の個人列消去中でも%sの遅延監査を匿名化する',async action=>{
    const tenant='guard-'+friendId;
    await native.prepare("INSERT INTO tenants(id,name) VALUES (?,'Synthetic')").bind(tenant).run();
    await native.prepare("INSERT INTO tenant_purge_guard(tenant_id,table_name) VALUES (?,'friends')").bind(tenant).run();
    await salonChartAuditStatement(db(),{friendId,tenantId:tenant,lineAccountId:'account',category:'business',action,targetId:friendId,sourceKind:'salon_chart_view',sourceId:friendId,actorPrincipalId:friendId,requestTraceId:friendId,ipPrefix:'127.0.0',before:{chartId:friendId},after:{friendId,photoId:friendId,bookingId:friendId}}).run();
    const row=await native.prepare('SELECT source_id,target_id,actor_principal_id,before_json,after_json,reason,request_trace_id,ip_prefix FROM audit_events WHERE tenant_id=?').bind(tenant).first();
    expect(Object.values(row!)).toEqual(Array(8).fill(null));
  });

  it('早期削除の依頼直後から遅延監査の個人列を残さない',async()=>{
    const tenant='requested-'+friendId;
    await native.prepare("INSERT INTO tenants(id,name,plan_status,purge_requested_at) VALUES (?,'Synthetic','canceled','2026-12-30T12:00:00+09:00')").bind(tenant).run();
    await salonChartAuditStatement(db(),{friendId,tenantId:tenant,lineAccountId:'account',category:'business',action:'salon_chart.view',targetId:friendId,actorPrincipalId:friendId,createdAt:'2026-12-30T12:00:01+09:00',after:{friendId}}).run();
    expect(await native.prepare('SELECT target_id,actor_principal_id,after_json FROM audit_events WHERE tenant_id=?').bind(tenant).first()).toEqual({target_id:null,actor_principal_id:null,after_json:null});
  });
  it('退会削除の待機・再開・削除後の遅延監査は個人列を復活させない',async()=>{
    const tenant='tenant-'+friendId;
    await native.prepare("INSERT INTO tenants(id,name,plan_status,retention_anchor_at) VALUES (?, 'Synthetic','canceled','2000-01-01')").bind(tenant).run();
    await native.prepare("UPDATE line_accounts SET tenant_id=? WHERE id='account'").bind(tenant).run();
    await photo('uploading','2999-01-01');
    await handover('account','purge-'+friendId);
    expect((await processTenantDataPurge({...env(),IMAGES:bucket()})).failedTenants).toBeGreaterThan(0);
    expect(await native.prepare('SELECT data_purged_at FROM tenants WHERE id=?').bind(tenant).first()).toMatchObject({data_purged_at:null});
    expect(await native.prepare('SELECT id FROM salon_visit_chart_photos WHERE friend_id=?').bind(friendId).first()).toBeTruthy();
    await native.prepare("UPDATE salon_visit_chart_photos SET purge_status='deleting' WHERE friend_id=?").bind(friendId).run();
    await processTenantDataPurge({...env(),IMAGES:bucket()});
    expect(objects.has(`private/salon-charts/${friendId}`)).toBe(false);
    for (const table of ['salon_friend_chart_notes','salon_visit_charts','salon_visit_chart_photos']) expect(await native.prepare(`SELECT * FROM ${table} WHERE friend_id=?`).bind(friendId).first()).toBeNull();
    expect(await native.prepare('SELECT id FROM media_file_scans WHERE id=?').bind('salon-'+scanId).first()).toBeNull();
    await salonChartAuditStatement(db(),{friendId,tenantId:tenant,lineAccountId:'account',category:'business',action:'salon_chart_photo.view',targetId:friendId,actorPrincipalId:'actor',after:{friendId,photoId:'photo'}}).run();
    const row=await native.prepare("SELECT source_id,target_id,actor_principal_id,before_json,after_json,reason,request_trace_id,ip_prefix FROM audit_events WHERE tenant_id=? ORDER BY rowid DESC LIMIT 1").bind(tenant).first();
    expect(Object.values(row!)).toEqual(Array(8).fill(null));
  },60000);

});
