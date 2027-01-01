import { it, expect } from 'vitest';
import { Hono } from 'hono';
import { createUidMigrationRun, postMileageEntry, getMileageSummaryForFriend, walletRowScopeSql, createMileageRewardDraft, importMileageRewardCodes, publishMileageReward, reserveMileageRewardRedemption } from '@line-crm/db';
import { createTestD1 } from '../test-utils/d1-sqlite.js';
import { mileageSnapshotSql } from '../features/identity/index.js';
import { friendMigrations } from './friend-migrations.js';
import type { Env } from '../worker-env.js';

function world() {
  const {db,raw}=createTestD1();
  raw.exec(`INSERT INTO line_accounts(id,channel_id,name,channel_access_token,channel_secret) VALUES ('A','A','元','x','x'),('B','B','先','x','x');
    INSERT INTO users(id,display_name) VALUES ('P','本人');
    INSERT INTO friends(id,line_user_id,line_account_id,user_id) VALUES ('a','Ua','A',NULL),('b','Ub','B','P'),('c','Uc','A',NULL),('d','Ud','B','P');`);
  const app=new Hono<Env>();app.use('*',async(c,next)=>{c.set('staff',{id:'owner2',name:'確認者',role:'owner',readOnly:false});await next();});app.route('/',friendMigrations);
  const request=(id:string,act:string)=>app.request(`/api/friends/migrations/${id}/${act}`,{method:'POST',headers:{'content-type':'application/json'},body:'{}'},{DB:db} as Env['Bindings']);
  const run=(pairs=1)=>createUidMigrationRun(db,{fromAccountId:'A',toAccountId:'B',purpose:'確認',sourceKind:'verified_api',createdBy:'owner1',mappings:Array.from({length:pairs},(_,i)=>({oldUid:i?'Uc':'Ua',newUid:i?'Ud':'Ub',evidenceType:'same_provider' as const}))});
  let key=0;
  const post=(f:string,amount:number,extra:Record<string,unknown>={})=>postMileageEntry(db,{beneficiaryFriendId:f,entryType:amount>0?'grant':'spend',amount,reason:'確認',source:'test',idempotencyKey:'k'+key++,...extra});
  return {db,raw,app,request,run,post};
}

it.each(['none','settle','lookup'])('借りの精算と期限切れ後の付与（精算の一時失敗=%s）',async(fail)=>{
  const w=world();try {
    const grant=await w.post('a',100);
    const reward=await createMileageRewardDraft(w.db,{lineAccountId:'A',draft:{name:'交換',rewardKind:'coupon',requiredMiles:100,customerMessage:'どうぞ'}});
    await importMileageRewardCodes(w.db,{rewardId:reward.id,lineAccountId:'A',codes:[{ciphertext:'fixture',fingerprint:'fixture'}]});await publishMileageReward(w.db,{id:reward.id,lineAccountId:'A'});
    await reserveMileageRewardRedemption(w.db,{lineAccountId:'A',friendId:'a',rewardId:reward.id,idempotencyKey:'spend',requestFingerprint:'fixture'});
    await w.post('a',-100,{entryType:'reversal',reversesEntryId:grant.id,voidReversedGrantLot:true});
    await w.post('b',100,{metadata:{expiresAt:new Date(Date.now()+3000).toISOString()}});
    const r=await w.run();const prepare=w.db.prepare.bind(w.db);let failed=false;
    if(fail!=='none')w.db.prepare=(sql)=>{if(!failed&&sql.includes(fail==='lookup'?'SELECT DISTINCT json_extract':'SELECT DISTINCT sl.program_id')){failed=true;throw new Error('temporary');}return prepare(sql);};
    expect((await w.request(r.id,'execute')).status).toBe(200);
    expect(w.raw.prepare('SELECT result FROM uid_migration_items').get()).toEqual({result:'applied'});
    if(fail!=='none'){expect(failed).toBe(true);expect((await w.request(r.id,'execute')).status).toBe(409);}
    expect(w.raw.prepare("SELECT remaining_amount FROM mileage_grant_lots WHERE beneficiary_key='user:P' AND remaining_amount>0").all()).toEqual([]);
    w.raw.exec("UPDATE mileage_grant_lots SET expires_at='2020-01-01' WHERE beneficiary_key='user:P'");
    await getMileageSummaryForFriend(w.db,'b');await w.post('b',100);
    expect((await getMileageSummaryForFriend(w.db,'b')).available).toBe(100);
  } finally {w.raw.close();}
});

it('同じ本人の失敗行を再実行して逆順で切り戻す',async()=>{
  const w=world();try {
    await w.post('a',100);await w.post('c',20);const r=await w.run(2);
    const first=w.raw.prepare('SELECT old_friend_id FROM uid_migration_items ORDER BY created_at,id LIMIT 1').get() as {old_friend_id:string};
    // 競合を確実に作り、1行だけ適用する。
    w.raw.prepare('UPDATE friends SET line_account_id=? WHERE id=?').run('B',first.old_friend_id);
    expect((await w.request(r.id,'execute')).status).toBe(200);
    w.raw.prepare('UPDATE friends SET line_account_id=? WHERE id=?').run('A',first.old_friend_id);
    expect((await w.request(r.id,'execute')).status).toBe(200);
    expect((await w.request(r.id,'rollback')).status).toBe(200);
    expect(w.raw.prepare("SELECT available FROM mileage_wallets WHERE beneficiary_key='friend:a'").get()).toEqual({available:100});
  }finally{w.raw.close();}
});

it('写しのない記録の同時切り戻しは結び付きを復活させない',async()=>{
  const w=world();try{const r=await w.run();await w.request(r.id,'execute');
    w.raw.exec("UPDATE uid_migration_items SET before_json=json_remove(before_json,'$.mileage'),after_json=json_remove(after_json,'$.mileage')");
    const results=await Promise.all([w.request(r.id,'rollback'),w.request(r.id,'rollback')]);
    expect(results.some(r=>r.status===200)).toBe(true);
    expect(w.raw.prepare("SELECT user_id FROM friends WHERE id='a'").get()).toEqual({user_id:null});
  }finally{w.raw.close();}
});

it.each(['ready','completed'])('件数超過は実行状態も本人も変更しない（状態=%s）',async(status)=>{
  const w=world();try{const r=await w.run();
    for(let i=0;i<500;i++)w.raw.prepare("INSERT INTO uid_migration_items(id,run_id,old_uid,new_uid,evidence_type,evidence_json,old_friend_id,new_friend_id,candidate_name,classification,conflict_reason,decision,decided_by,decided_at,result,error_message,before_json,after_json,created_at,updated_at) SELECT ? ,run_id,old_uid,new_uid,evidence_type,evidence_json,old_friend_id,new_friend_id,candidate_name,classification,conflict_reason,decision,decided_by,decided_at,result,error_message,before_json,after_json,created_at,updated_at FROM uid_migration_items LIMIT 1").run('extra'+i);
    w.raw.prepare('UPDATE uid_migration_runs SET status=?').run(status);
    const before=w.raw.prepare('SELECT * FROM uid_migration_runs').all();
    const response=await w.request(r.id,'execute');expect(response.status).toBe(422);expect(await response.json()).toMatchObject({error:'1回に500組まで。分けて実行してください'});
    expect(w.raw.prepare('SELECT * FROM uid_migration_runs').all()).toEqual(before);
    const response2=await w.app.request('/api/friends/migrations',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({fromAccountId:'A',toAccountId:'B',purpose:'確認',mappings:Array.from({length:501},()=>({oldUid:'Ua'}))})},{DB:w.db} as Env['Bindings']);expect(response2.status).toBe(400);
  }finally{w.raw.close();}
});

it('退避済みの本人を断る理由を返す',async()=>{
  const w=world();try{w.raw.exec("UPDATE users SET status='archived' WHERE id='P'");const r=await w.run();await w.request(r.id,'execute');
    expect(w.raw.prepare('SELECT error_message FROM uid_migration_items').get()).toEqual({error_message:'本人が退避済みか、会社の所属を確認できないため移行できません'});
  }finally{w.raw.close();}
});

it.each([true,false])('索引で絞った写しは全プログラム・本人・未連携の台帳で一致する（圧縮=%s）',async(compact)=>{
 const w=world();try{await w.post('a',100);await w.post('b',30);await w.post('c',20);w.raw.exec("INSERT INTO mileage_programs(id,code,name,created_at,updated_at) VALUES ('second','second','別','2026-01-01','2026-01-01')");await w.post('a',7,{programId:'second',status:'pending'});const indexed=mileageSnapshotSql(compact);
 const scope=`(${walletRowScopeSql('ml','uid','fa')} OR ${walletRowScopeSql('ml','NULL','fa')} OR ${walletRowScopeSql('ml','NULL','fb')})`;
 const plan=w.raw.prepare('EXPLAIN QUERY PLAN '+indexed).all('P','a','b') as {detail:string}[];
 expect(plan.filter(row=>row.detail.includes('SCAN ml'))).toEqual([]);
 expect(plan.some(row=>row.detail.includes('SEARCH ml USING INTEGER PRIMARY KEY'))).toBe(true);
 const scan=indexed.replace(/ml\.rowid IN \([\s\S]*?UNION SELECT fb FROM scope\)\)/g,scope);
 expect(scan).not.toBe(indexed);
 for(const args of [['P','a','b'],['none','a','c'],['P','c','d']])expect(await w.db.prepare(indexed).bind(...args).first()).toEqual(await w.db.prepare(scan).bind(...args).first());
 }finally{w.raw.close();}
});

it('同じ本人への複数行の精算は1回だけ行い、切り戻しの案内を返す',async()=>{
 const w=world();try{await w.post('a',100);await w.post('c',20);const r=await w.run(2);const prepare=w.db.prepare.bind(w.db);let settlements=0;
 w.db.prepare=sql=>{if(sql.includes('SELECT DISTINCT sl.program_id'))settlements++;return prepare(sql);};
 expect((await w.request(r.id,'execute')).status).toBe(200);expect(settlements).toBe(1);
 await w.post('b',5);const response=await w.request(r.id,'rollback');expect(response.status).toBe(409);
 expect(await response.json()).toMatchObject({error:expect.stringContaining('統合ユーザーの詳細で1人ずつ「解除する」')});
 }finally{w.raw.close();}
});

it('台帳の移動は友だちとプログラムの索引で対象を探す',async()=>{
 const w=world();try{
  await w.post('a',100);const r=await w.run();const prepare=w.db.prepare.bind(w.db);const queries:Array<{sql:string;values:unknown[]}>=[];
  w.db.prepare=sql=>{const statement=prepare(sql);if(sql.startsWith('UPDATE mileage_ledger')){const bind=statement.bind.bind(statement);statement.bind=(...values)=>{queries.push({sql,values});return bind(...values);};}return statement;};
  expect((await w.request(r.id,'execute')).status).toBe(200);expect(queries.length).toBeGreaterThan(0);
  for(const {sql,values} of queries){const plan=w.raw.prepare('EXPLAIN QUERY PLAN '+sql).all(...values) as {detail:string}[];
   expect(plan.some(row=>/SEARCH mileage_ledger USING INDEX idx_mileage_ledger_friend \(program_id=\? AND beneficiary_friend_id=\?\)/.test(row.detail))).toBe(true);
  }
 }finally{w.raw.close();}
});
