import { listTestR2Objects } from '../test-utils/r2-list.js';
import { expect, it } from 'vitest';
import { createTestD1 } from '../test-utils/d1-sqlite.js';
import { processTenantDataPurge } from './tenant-data-purge.js';

it('新しい保持行の個人項目と接続情報は対象会社だけ消え、一意の空値は重ならない', async () => {
  const s = createTestD1({foreignKeys:true,now:()=>new Date('2026-12-27T00:00:00Z')});
  const run = (sql:string,...params:unknown[]) => s.raw.prepare(sql).run(...params);
  const all = (table:string) => s.raw.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all() as Record<string,unknown>[];
  try {
    for (const t of ['ended','live']) {
      run("INSERT INTO tenants(id,name,plan_status,retention_anchor_at) VALUES(?,?,?,?)",t,t,t==='ended'?'canceled':'active',t==='ended'?'2026-01-01':null);
      run("INSERT INTO line_accounts(id,tenant_id,name,channel_id,channel_access_token,channel_secret) VALUES(?,?,?,?,?,?)",t,t,t,t,'token','secret');
      run("INSERT INTO visit_stamp_cards(id,tenant_id,name,settings_json) VALUES(?,?,?,'{}')",t,t,`private-${t}`);
      run("INSERT INTO ai_connections(id,organization_id,account_id,name,access_hash,refresh_hash,previous_refresh_hash,expires_at,created_by,created_at) VALUES(?,?,?,?,?,?,?,'2027-01-01','private-staff','2026-01-01')",t,t,t,`private-${t}`,`access-${t}`,`refresh-${t}`,`previous-${t}`);
      run("INSERT INTO ai_connect_logs(id,connection_id,kind,result,summary,at) VALUES(?,?,'call','ok','private-summary','2026-01-01')",t,t);
      run("INSERT INTO account_email_connections(id,account_id,address,mailbox,status,created_at) VALUES(?,?,?,?,'connected','2026-01-01')",t,t,`${t}@example.invalid`,t);
      run("INSERT INTO account_email_logins(connection_id,provider,imap_host,smtp_host,smtp_port,password_encrypted,uid_validity,last_uid,updated_at) VALUES(?,'gmail','imap.example.invalid','smtp.example.invalid',465,?,'1',0,'2026-01-01')",t,`encrypted-${t}`);
      for (const n of [1,2]) {
        const id=`${t}-${n}`;
        run("INSERT INTO visit_stamp_series_members(id,tenant_id,series_id,program_id,holder_key,current_card_id,erased_friend_ids_json) VALUES(?,?,?,?,?,?,'[\"private-friend\"]')",id,t,t,t,`holder-${id}`,t);
        run("INSERT INTO visit_stamp_award_operations(id,tenant_id,program_id,holder_key,operation_key,payload_hash,payload_json,allocation_plan_json,status,total_delta) VALUES(?,?,?,?,?,?,?,?,'completed',1)",id,t,t,`holder-${id}`,`operation-${id}`,`hash-${id}`,'{"name":"private"}','{"name":"private"}');
        run("INSERT INTO visit_stamp_issued_cards(id,member_id,card_id,ordinal,slot_count,issued_at) VALUES(?,?,?,1,10,'2026-01-01')",id,id,t);
        run("INSERT INTO visit_stamp_issue_allocations(id,operation_id,issued_card_id,delta,kind,part_no,occurred_at) VALUES(?,?,?,1,'award',0,'2026-01-01')",id,id,id);
      }
    }
    const tables=['visit_stamp_issued_cards','visit_stamp_issue_allocations','visit_stamp_cards','visit_stamp_series_members','visit_stamp_award_operations','ai_connections','ai_connect_logs','account_email_connections','account_email_logins'];
    const live = (table:string) => all(table).filter(row => row.tenant_id==='live'||row.organization_id==='live'||row.id==='live'||String(row.id).startsWith('live-')||row.connection_id==='live');
    const before=Object.fromEntries(tables.map(t=>[t,live(t)]));
    expect(await processTenantDataPurge({DB:s.db,TENANT_PERSONAL_DATA_PURGE_ENABLED:'true'}, {now:'2026-12-27T00:00:00Z'})).toMatchObject({completed:1,failedTenants:0});
    for(const table of tables) expect(live(table),table).toEqual(before[table]);
    expect(s.raw.prepare("SELECT status,name,access_hash,refresh_hash,previous_refresh_hash FROM ai_connections WHERE id='ended'").get()).toEqual({status:'stopped',name:'',access_hash:null,refresh_hash:null,previous_refresh_hash:null});
    expect(s.raw.prepare("SELECT summary FROM ai_connect_logs WHERE id='ended'").get()).toEqual({summary:''});
    expect(s.raw.prepare("SELECT * FROM account_email_logins WHERE connection_id='ended'").get()).toBeUndefined();
    for(const table of ['visit_stamp_series_members','visit_stamp_award_operations']) {
      const rows=all(table).filter(row=>row.tenant_id==='ended');
      expect(rows).toHaveLength(2);
      expect(new Set(rows.map(row=>row.holder_key)).size).toBe(2);
      for(const row of rows) expect(row.holder_key).toMatch(/^purged:[0-9a-f]{32}$/);
      if(table==='visit_stamp_series_members') for(const row of rows) expect(row.erased_friend_ids_json).toBe('[]');
      else {
        expect(new Set(rows.map(row=>row.operation_key)).size).toBe(2);
        for(const row of rows) {
          expect(row.operation_key).toMatch(/^purged:[0-9a-f]{32}$/);
          expect(row.payload_hash).toMatch(/^purged:[0-9a-f]{57}$/);
          expect(row.payload_json).toBe('{}');expect(row.allocation_plan_json).toBeNull();
        }
      }
    }
    expect(s.raw.prepare("SELECT name,settings_json FROM visit_stamp_cards WHERE id='ended'").get()).toEqual({name:'',settings_json:'{}'});
    expect(all('visit_stamp_issued_cards').filter(row=>String(row.id).startsWith('ended-')).map(row=>row.slot_count)).toEqual([10,10]);
    expect(all('visit_stamp_issue_allocations').filter(row=>String(row.id).startsWith('ended-')).map(row=>row.delta)).toEqual([1,1]);
    expect(s.raw.pragma('foreign_key_check')).toEqual([]);
  } finally { s.raw.close(); }
});

it('UPDATEの守りを含むbootstrapでも退会した会社の統括メディアだけ連鎖で消える', async () => {
  const s=createTestD1({foreignKeys:true,now:()=>new Date('2026-12-27T00:00:00Z')});
  try {
    expect(s.raw.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type='trigger' AND tbl_name='hq_media' AND sql LIKE '%tenant_purge_guard%'").get()).toEqual({n:3});
    for(const t of ['ended','live']) {
      s.raw.prepare("INSERT INTO tenants(id,name,plan_status,retention_anchor_at) VALUES(?,?,?,?)").run(t,t,t==='ended'?'canceled':'active',t==='ended'?'2026-01-01':null);
      s.raw.prepare("INSERT INTO media(id,kind,filename,mime_type,size_bytes,r2_key) VALUES(?,'image','a.png','image/png',10,?)").run(t,`private/hq-media/${t}/a.png`);
      s.raw.prepare("INSERT INTO hq_media(id,tenant_id,media_id,source) VALUES(?,?,?,'upload')").run(t,t,t);
    }
    const before=s.raw.prepare("SELECT * FROM media WHERE id='live'").get();
    const beforeHq=s.raw.prepare("SELECT * FROM hq_media WHERE id='live'").get();
    const IMAGES={list: async (options: R2ListOptions) => listTestR2Objects([], options), delete:async()=>{}} as unknown as R2Bucket;
    expect(await processTenantDataPurge({DB:s.db,IMAGES,TENANT_PERSONAL_DATA_PURGE_ENABLED:'true'},{now:'2026-12-27T00:00:00Z'})).toMatchObject({completed:1,failedTenants:0});
    for(const table of ['media','hq_media']) expect(s.raw.prepare(`SELECT * FROM ${table} WHERE id='ended'`).get()).toBeUndefined();
    expect(s.raw.prepare("SELECT * FROM media WHERE id='live'").get()).toEqual(before);
    expect(s.raw.prepare("SELECT * FROM hq_media WHERE id='live'").get()).toEqual(beforeHq);
  } finally {s.raw.close();}
});
