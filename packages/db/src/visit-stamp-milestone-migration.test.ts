import {readFileSync,readdirSync} from 'node:fs';
import {join} from 'node:path';
import Database from 'better-sqlite3';
import {beforeAll,it,expect} from 'vitest';
const root=join(import.meta.dirname,'..'),migration=readFileSync(join(root,'migrations/843_visit_stamp_milestone_cards.sql'),'utf8');
function buildBeforeMigration(){
 const db=new Database(':memory:');db.exec(readFileSync(join(root,'schema.sql'),'utf8'));
 const names=readdirSync(join(root,'migrations')).filter(n=>n.endsWith('.sql')&&Number(n.split('_')[0])<840).sort((a,b)=>Number(a.split('_')[0])-Number(b.split('_')[0])||a.localeCompare(b));
 for(const name of names)for(const sql of readFileSync(join(root,'migrations',name),'utf8').split(/;\s*(?:\r?\n|$)/).map(s=>s.trim()).filter(Boolean)){
  try{db.exec(sql);}catch(error){if(!/already exists|duplicate column name/i.test(String(error)))throw error;}
 }
 db.pragma('foreign_keys=ON');db.exec(`INSERT INTO line_accounts(id,name,channel_id,channel_secret,channel_access_token,tenant_id) VALUES('shop','試験','fixture','fixture','fixture','00000000-0000-4000-8000-000000000001');
 INSERT INTO friends(id,line_user_id,line_account_id) VALUES('friend','U-fixture','shop');
 INSERT INTO visit_stamp_cards(id,tenant_id,name,settings_json) SELECT 'card',tenant_id,'従来のカード','{}' FROM line_accounts WHERE id='shop';
 INSERT INTO visit_stamp_card_accounts(card_id,line_account_id) VALUES('card','shop');INSERT INTO visit_stamp_wallets(card_id,friend_id) VALUES('card','friend');
 INSERT INTO visit_stamp_entries(id,card_id,friend_id,line_account_id,kind,delta,reason,idempotency_key,occurred_at) VALUES('entry','card','friend','shop','manual',23,'来店','before',datetime('now'));
 INSERT INTO visit_stamp_redemptions(id,card_id,friend_id,line_account_id,reward_id,reward_name,stamps,request_id,status) VALUES('reward','card','friend','shop','coffee','コーヒー',5,'before','used');`);
 return db;
}
let legacyImage:Buffer;
beforeAll(()=>{const db=buildBeforeMigration();try{legacyImage=db.serialize();}finally{db.close();}},30000);
function beforeMigration(){const db=new Database(legacyImage);db.pragma('foreign_keys=ON');return db;}
it('840は旧データ・既存トリガーを変更せず追加でき、外部キー違反を作らない',()=>{
 const db=beforeMigration();try{
 const tables=['visit_stamp_cards','visit_stamp_wallets','visit_stamp_entries','visit_stamp_redemptions'];
 const before=tables.map(t=>db.prepare(`SELECT * FROM ${t}`).all() as Array<Record<string,unknown>>);
 const triggers=db.prepare("SELECT name,sql FROM sqlite_master WHERE type='trigger' ORDER BY name").all();
 db.transaction(()=>db.exec(migration))();
 for(let i=0;i<tables.length;i++){const now=db.prepare(`SELECT * FROM ${tables[i]}`).all() as Array<Record<string,unknown>>;expect(now.map(row=>Object.fromEntries(Object.keys(before[i][0]).map(key=>[key,row[key]])))).toEqual(before[i]);}
 expect(db.prepare("SELECT name,sql FROM sqlite_master WHERE type='trigger' ORDER BY name").all()).toEqual(triggers);
 expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
 expect(db.prepare("SELECT reward_rule,is_current FROM visit_stamp_cards WHERE id='card'").get()).toEqual({reward_rule:'balance',is_current:1});
 }finally{db.close();}
});
it('発行・操作・特典の一意制約とマス数の上限をDBでも守る',()=>{
 const db=beforeMigration();try{
 db.exec(migration);db.exec(`INSERT INTO visit_stamp_series_members(id,tenant_id,series_id,program_id,holder_key,friend_id,current_card_id) SELECT 'member',tenant_id,'card','card','holder','friend','card' FROM visit_stamp_cards WHERE id='card';
 INSERT INTO visit_stamp_issued_cards(id,member_id,card_id,ordinal,slot_count,issued_at) VALUES('issue','member','card',1,20,datetime('now'));`);
 expect(()=>db.exec("INSERT INTO visit_stamp_issued_cards(id,member_id,card_id,ordinal,slot_count,issued_at) VALUES('another','member','card',2,20,datetime('now'))")).toThrow(/UNIQUE/);
 expect(()=>db.exec("UPDATE visit_stamp_issued_cards SET progress=21 WHERE id='issue'")).toThrow(/CHECK/);
 db.exec("UPDATE visit_stamp_redemptions SET issued_card_id='issue' WHERE id='reward'");
 expect(()=>db.exec("INSERT INTO visit_stamp_redemptions(id,card_id,friend_id,line_account_id,reward_id,reward_name,stamps,request_id,issued_card_id) VALUES('second','card','friend','shop','other','別の特典',5,'another','issue')")).toThrow(/UNIQUE/);
 const op=db.prepare("INSERT INTO visit_stamp_award_operations(id,tenant_id,program_id,holder_key,operation_key,payload_hash,payload_json,total_delta) SELECT ?,tenant_id,'card','holder',?,'{}','{}',1 FROM visit_stamp_cards WHERE id='card'");
 op.run('op','one');expect(()=>op.run('another-op','two')).toThrow(/UNIQUE/);
 expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
 }finally{db.close();}
});
it('表と索引のCREATE文は適用済みの状態でも再実行できる',()=>{
 const db=beforeMigration();try{
 db.exec(migration);
 const creates=migration.split(/;\s*(?:\r?\n|$)/).map(s=>s.trim()).filter(s=>/^CREATE\b/i.test(s));
 expect(creates.length).toBeGreaterThan(0);
 for(const sql of creates)expect(()=>db.exec(sql)).not.toThrow();
 }finally{db.close();}
});
