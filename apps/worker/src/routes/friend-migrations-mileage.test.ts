import { describe, it, expect } from 'vitest';
import { Hono } from 'hono';
import { createUidMigrationRun, postMileageEntry, createMileageRewardDraft, importMileageRewardCodes, publishMileageReward, reserveMileageRewardRedemption, refundMileageRewardRedemption } from '@line-crm/db';
import { createTestD1 } from '../test-utils/d1-sqlite.js';
import { friendMigrations } from './friend-migrations.js';
import type { Env } from '../worker-env.js';

describe('友だち移行のマイル', () => {
  it.each(['normal','rollback-tenant-race','bulk','tenant-own','legacy-own','shared-reordered','shared-activity','shared-race','shared','tenant-race','reserved','refunded','foreign-user','create','existing','pending','expired','debt','program','many','spent','earned','batch-failure','grant-race','rollback-race','tenant'])('%s: 移行と切り戻しで残高を守る', async (mode) => {
    const shared=mode.startsWith('shared');
    const { db, raw } = createTestD1();
    const prepare=db.prepare.bind(db);
    db.prepare=(sql)=>{const statement=prepare(sql); const bind=statement.bind.bind(statement); statement.bind=(...values)=>{expect(values.length).toBeLessThanOrEqual(100);return bind(...values);};return statement;};
    try {
      raw.exec(`INSERT INTO line_accounts(id,channel_id,name,channel_access_token,channel_secret) VALUES
        ('from','from','元','fixture','fixture'),('to','to','先','fixture','fixture');
        INSERT INTO friends(id,line_user_id,line_account_id) VALUES ('fa','Ua','from');`);
      if(mode!=='create') raw.exec(`INSERT INTO friends(id,line_user_id,line_account_id) VALUES ('fb','Ub','to');`);
      if(mode==='tenant-own'||mode==='legacy-own') raw.exec(`INSERT INTO tenants(id,name) VALUES ('other','自社'); UPDATE line_accounts SET tenant_id='other' WHERE id IN ('from','to');`);
      if(mode==='legacy-own') raw.exec(`INSERT INTO users(id,display_name) VALUES ('person','本人'); UPDATE friends SET user_id='person' WHERE id='fb';`);
      if(mode==='existing') raw.exec(`INSERT INTO users(id,display_name) VALUES ('person','本人'); UPDATE friends SET user_id='person' WHERE id='fb'; INSERT INTO friends(id,line_user_id,line_account_id,user_id) VALUES ('fc','Uc','from','person');`);
      if(shared) raw.exec(`INSERT INTO users(id,display_name) VALUES ('person','本人'); UPDATE friends SET user_id='person' WHERE id='fb'; INSERT INTO friends(id,line_user_id,line_account_id,user_id) VALUES ('fc','Uc','from',NULL),('fd','Ud','to','person');`);
      if(mode==='program') raw.exec(`INSERT INTO mileage_programs(id,code,name,created_at,updated_at) VALUES ('other','other','別','2026-01-01','2026-01-01');`);
      if(mode==='tenant-race'||mode==='rollback-tenant-race') raw.exec(`INSERT INTO tenants(id,name) VALUES ('other','別会社');`);
      if(mode==='tenant') raw.exec(`INSERT INTO tenants(id,name) VALUES ('other','別会社'); UPDATE line_accounts SET tenant_id='other' WHERE id='to';`);
      if(mode==='existing') await postMileageEntry(db,{beneficiaryFriendId:'fb',entryType:'grant',amount:70,reason:'見本',source:'test',idempotencyKey:'grant-b'});
      await postMileageEntry(db,{beneficiaryFriendId:'fa',entryType:'grant',amount:100,reason:'見本',source:'test',idempotencyKey:'grant-a',status:mode==='pending'?'pending':'available',metadata:mode==='expired'?{expiresAt:'2020-01-01T00:00:00Z'}:undefined});
      if(mode==='debt') await postMileageEntry(db,{beneficiaryFriendId:'fa',entryType:'reversal',amount:-160,reason:'借り',source:'test',idempotencyKey:'debt'});
      if(mode==='program') await postMileageEntry(db,{beneficiaryFriendId:'fa',programId:'other',entryType:'grant',amount:25,reason:'別',source:'test',idempotencyKey:'program'});
      if(mode==='many') for(let i=0;i<105;i++) await postMileageEntry(db,{beneficiaryFriendId:'fa',entryType:'grant',amount:1,reason:'山',source:'test',idempotencyKey:'many-'+i});
      let redemptionId:string|undefined;
      if(mode==='reserved'||mode==='refunded') {
        const reward=await createMileageRewardDraft(db,{lineAccountId:'from',draft:{name:'見本',rewardKind:'coupon',requiredMiles:30,customerMessage:'どうぞ'}});
        await importMileageRewardCodes(db,{rewardId:reward.id,lineAccountId:'from',codes:[{ciphertext:'fixture',fingerprint:'fixture'}]});
        await publishMileageReward(db,{id:reward.id,lineAccountId:'from'});
        redemptionId=(await reserveMileageRewardRedemption(db,{lineAccountId:'from',friendId:'fa',rewardId:reward.id,idempotencyKey:'reserved',requestFingerprint:'fixture'})).redemption.id;
      }
      if(mode==='foreign-user') raw.exec(`INSERT INTO tenants(id,name) VALUES ('foreign','別会社'); INSERT INTO users(id,tenant_id,display_name) VALUES ('foreign','foreign','別人'); UPDATE friends SET user_id='foreign' WHERE id='fb';`);
      if(mode==='bulk') for(let index=1;index<105;index++) {
        raw.prepare(`INSERT INTO friends(id,line_user_id,line_account_id) VALUES (?,?,'from'),(?,?,'to')`).run('old-'+index,'Ua'+index,'new-'+index,'Ub'+index);
        await postMileageEntry(db,{beneficiaryFriendId:'old-'+index,entryType:'grant',amount:1,reason:'多数の移行',source:'test',idempotencyKey:'bulk-'+index});
      }
      const initial = raw.prepare('SELECT program_id,beneficiary_key,available,pending FROM mileage_wallets ORDER BY program_id,beneficiary_key').all();
      if(shared) await postMileageEntry(db,{beneficiaryFriendId:'fc',entryType:'grant',amount:20,reason:'同じ本人',source:'test',idempotencyKey:'shared'});
      const run = await createUidMigrationRun(db,{fromAccountId:'from',toAccountId:'to',purpose:'確認',sourceKind:'verified_api',createdBy:'owner-a',mappings:[{oldUid:'Ua',newUid:'Ub',evidenceType:'same_provider'},...(mode==='bulk'?Array.from({length:104},(_,index)=>({oldUid:'Ua'+(index+1),newUid:'Ub'+(index+1),evidenceType:'same_provider' as const})):[]),...(shared?[{oldUid:'Uc',newUid:'Ud',evidenceType:'same_provider' as const}]:[])]});
      if(mode==='create') raw.exec(`UPDATE uid_migration_items SET decision='create'; UPDATE uid_migration_runs SET status='ready';`);
      const app = new Hono<Env>();
      app.use('*',async(c,next)=>{ c.set('staff',{id:'owner-b',name:'実行者',role:'owner',readOnly:false,tenantId:(mode==='tenant-own'||mode==='legacy-own')?'other':undefined}); await next(); });
      app.route('/',friendMigrations);
      const request=(action:string)=>app.request(`/api/friends/migrations/${run.id}/${action}`,{method:'POST',headers:{'content-type':'application/json'},body:'{}'},{DB:db} as Env['Bindings']);
      const batch=db.batch.bind(db);
      let injected=false;
      if(mode==='shared-activity') db.batch=async<T>(statements:D1PreparedStatement[])=>{
        const results=await batch<T>(statements);
        if(!injected && statements.length>5) {injected=true;await postMileageEntry(db,{beneficiaryFriendId:'fa',entryType:'grant',amount:10,reason:'移行の間',source:'test',idempotencyKey:'between'});}
        return results;
      };
      if(mode==='batch-failure'||mode==='grant-race'||mode==='tenant-race') db.batch=async(statements)=>{
        if(!injected && statements.length>5) {
          injected=true;
          if(mode==='tenant-race') {raw.exec(`UPDATE line_accounts SET tenant_id='other' WHERE id IN ('from','to');`);return batch(statements);}
          if(mode==='batch-failure') return batch([...statements,db.prepare("SELECT json('failure')")]);
          await postMileageEntry(db,{beneficiaryFriendId:'fa',entryType:'grant',amount:10,reason:'競合',source:'test',idempotencyKey:'race'});
        }
        return batch(statements);
      };
      expect((await request('execute')).status).toBe(mode==='tenant'?404:200);
      if(mode==='tenant') {expect(raw.prepare("SELECT user_id FROM friends WHERE id='fa'").get()).toEqual({user_id:null}); return;}
      if(mode==='tenant-race') {expect(raw.prepare("SELECT user_id FROM friends WHERE id='fa'").get()).toEqual({user_id:null});expect(raw.prepare('SELECT result FROM uid_migration_items').get()).toEqual({result:'failed'});return;}
      if(mode==='foreign-user') {expect(raw.prepare("SELECT user_id FROM friends WHERE id='fa'").get()).toEqual({user_id:null});expect(raw.prepare('SELECT result FROM uid_migration_items').get()).toEqual({result:'failed'});return;}
      if(mode==='batch-failure'||mode==='grant-race') {
        expect(raw.prepare("SELECT user_id FROM friends WHERE id='fa'").get()).toEqual({user_id:null});
        expect(raw.prepare('SELECT result FROM uid_migration_items').get()).toEqual({result:'failed'});
        db.batch=batch;
        expect((await request('execute')).status).toBe(200);
      }

      const user = (raw.prepare('SELECT user_id FROM friends WHERE line_platform_user_id=?').get('Ub') as {user_id:string}).user_id;
      expect(raw.prepare("SELECT COUNT(*) AS n FROM mileage_grant_lots lot JOIN mileage_ledger ledger ON ledger.id=lot.ledger_entry_id WHERE lot.beneficiary_key IS NOT 'user:'||ledger.beneficiary_user_id").get()).toEqual({n:0});
      const amount=shared?(mode==='shared-activity'?130:120):(mode==='reserved'||mode==='refunded')?70:mode==='debt'?-60:mode==='many'?205:mode==='existing'?170:mode==='grant-race'?110:100;
      expect(raw.prepare("SELECT available,pending FROM mileage_wallets WHERE beneficiary_key=? AND program_id='default'").get('user:'+user)).toEqual({available:mode==='pending'?0:amount,pending:mode==='pending'?100:0});
      expect((await request('execute')).status).toBe(409);
      if(mode==='shared-reordered') raw.exec(`UPDATE uid_migration_items SET created_at=CASE old_uid WHEN 'Ua' THEN '2030-01-01' ELSE '2020-01-01' END;`);
      if(mode==='shared-activity') {expect((await request('rollback')).status).toBe(409);expect(raw.prepare('SELECT available FROM mileage_wallets WHERE beneficiary_key=?').get('user:'+user)).toEqual({available:130});return;}
      if(mode==='shared-race') {
        let raced=false;
        db.batch=async(statements)=>{if(!raced){raced=true;await postMileageEntry(db,{beneficiaryFriendId:'fa',entryType:'grant',amount:10,reason:'競合',source:'test',idempotencyKey:'shared-race'});}return batch(statements);};
        expect((await request('rollback')).status).toBe(409);expect(raw.prepare('SELECT available FROM mileage_wallets WHERE beneficiary_key=?').get('user:'+user)).toEqual({available:130});return;
      }
      if(shared) {expect((await request('rollback')).status).toBe(200);expect(raw.prepare("SELECT available FROM mileage_wallets WHERE beneficiary_key='friend:fa'").get()).toEqual({available:100});expect(raw.prepare("SELECT available FROM mileage_wallets WHERE beneficiary_key='friend:fc'").get()).toEqual({available:20});return;}
      if(mode==='refunded') {
        await refundMileageRewardRedemption(db,{redemptionId:redemptionId!,reason:'返す'});
        expect(raw.prepare('SELECT available FROM mileage_wallets WHERE beneficiary_key=?').get('user:'+user)).toEqual({available:100});
        expect((await request('rollback')).status).toBe(409);return;
      }
      if(mode==='earned'||mode==='spent') {
        await postMileageEntry(db,{beneficiaryFriendId:'fb',entryType:mode==='spent'?'spend':'grant',amount:mode==='spent'?-30:20,reason:'移行後',source:'test',idempotencyKey:'after'});
        expect((await request('rollback')).status).toBe(409);
        expect(raw.prepare("SELECT user_id FROM friends WHERE id='fa'").get()).toEqual({user_id:user});
        return;
      }
      if(mode==='rollback-tenant-race') {
        let raced=false;
        db.batch=async(statements)=>{if(!raced){raced=true;raw.exec(`UPDATE line_accounts SET tenant_id='other' WHERE id IN ('from','to');`);}return batch(statements);};
        expect((await request('rollback')).status).toBe(409);
        expect(raw.prepare('SELECT available FROM mileage_wallets WHERE beneficiary_key=?').get('user:'+user)).toEqual({available:100});return;
      }
      if(mode==='rollback-race') {
        let raced=false;
        db.batch=async(statements)=>{if(!raced){raced=true; await postMileageEntry(db,{beneficiaryFriendId:'fb',entryType:'grant',amount:10,reason:'競合',source:'test',idempotencyKey:'rollback-race'});} return batch(statements);};
        expect((await request('rollback')).status).toBe(409);
        expect(raw.prepare("SELECT user_id FROM friends WHERE id='fa'").get()).toEqual({user_id:user});
        return;
      }
      expect((await request('rollback')).status).toBe(200);
      const restored=raw.prepare("SELECT program_id,beneficiary_key,available,pending FROM mileage_wallets WHERE beneficiary_key NOT LIKE 'user:%' OR available<>0 OR pending<>0 ORDER BY program_id,beneficiary_key").all();
      if(mode!=='grant-race') expect(restored).toEqual(initial);
      expect((await request('rollback')).status).toBe(409);
    } finally {raw.close();}
  });
});
