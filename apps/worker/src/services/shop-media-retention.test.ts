import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {createTestD1,type SqliteD1} from '../test-utils/d1-sqlite.js';
let t:SqliteD1;
beforeEach(()=>{
 t=createTestD1({foreignKeys:true});
});
afterEach(()=>t.raw.close());
it('削除中のキーを予約担当者のURLへ追加するとDBが拒否する',()=>{
 t.raw.exec(`INSERT INTO tenants(id,name) VALUES('shop-tenant','T');
 INSERT INTO line_accounts(id,name,tenant_id,channel_id,channel_secret,channel_access_token) VALUES('shop-account','A','shop-tenant','c','s','t');
 INSERT INTO shop_media_cleanup_jobs(id,line_account_id,tenant_id,media_id,kind,subject_id,generation,state,tokens_json,keys_json,next_attempt_at,destructive_started)
 VALUES('job','shop-account','shop-tenant','shop-media','media','shop-media','g','deleting','["media/shop-account/final/test.png"]','["media/shop-account/final/test.png"]','2030-01-01',1);`);
 expect(()=>t.raw.prepare("INSERT INTO staff(id,line_account_id,name,display_name,profile_image_url) VALUES('s','shop-account','S','S',?)").run('https://example.test/media/shop-account/final/test.png')).toThrow('SHOP_MEDIA_DELETING');
});
import {assertShopMediaCoverage} from './shop-media-coverage.js';
import {discoverShopMediaCleanup} from './shop-media-maintenance.js';
import {runShopMediaCleanup} from './shop-media-cleanup.js';
import {trashShopMedia} from './shop-media-trash.js';
import {purgeInvocationBudget} from './hq-media-invocation.js';
import {shopMediaPurgeEnabled,runShopMediaPurgeTick} from './shop-media-purge-tick.js';
import {shopReferences,shopFenceReferences,shopFenceSql} from './shop-media-plan.js';
import type {Env} from '../worker-env.js';
const now=new Date('2030-06-01T00:00:00Z');
function seed(published=false){
 t.raw.exec(`INSERT INTO tenants(id,name) VALUES('shop-tenant','T');
 INSERT INTO line_accounts(id,name,tenant_id,channel_id,channel_secret,channel_access_token) VALUES('shop-account','A','shop-tenant','c','s','t');
 INSERT INTO media(id,line_account_id,kind,filename,mime_type,size_bytes,r2_key) VALUES('shop-media','shop-account','image','test.png','image/png',1,'media/shop-account/final/new.png');
 INSERT INTO media_versions(id,media_id,version_no,r2_key,mime_type,size_bytes,scan_status) VALUES('shop-old','shop-media',1,'media/shop-account/final/old.png','image/png',1,'verified');
 UPDATE media_versions SET superseded_at='2030-01-01T00:00:00Z' WHERE id='shop-old';`);
 t.raw.exec("UPDATE media_versions SET published_at='2029-01-01T00:00:00Z' WHERE id='shop-old'; INSERT INTO shop_media_publication_history(version_id,media_id,r2_key,state,observed_at) SELECT id,media_id,r2_key,'unpublished','2030-01-01' FROM media_versions");
 if(published)t.raw.exec("UPDATE shop_media_publication_history SET state='published'");
 const bucket={delete:vi.fn(async(_key:string)=>{})} as unknown as R2Bucket;
 return bucket;
}
async function finish(bucket:R2Bucket,id:string,date=now){
 for(let i=0;i<100;i++){const result=await runShopMediaCleanup(t.db,bucket,id,date);if(result!=='continued')return result;}
 throw new Error('no progress');
}
it('schemaと生成triggerが一致する',async()=>{
 await assertShopMediaCoverage(t.db);
 for(const r of shopFenceReferences)for(const op of ['INSERT','UPDATE'] as const){
  const actual=t.raw.prepare("SELECT sql FROM sqlite_master WHERE type='trigger' AND name=?").get(`shop_media_ref_${r.table}_${op.toLowerCase()}`) as {sql:string};
  expect(actual.sql.replace(/\s+/g,' ').trim()).toBe(shopFenceSql(r.table,r.columns,op).replace(/;$/,''));
 }
});
it('90日後の未公開・参照ゼロ旧版だけ消し再実行は冪等',async()=>{
 const bucket=seed(),id=(await discoverShopMediaCleanup(t.db,now))!;
 expect(await finish(bucket,id)).toBe('done');
 expect(bucket.delete).toHaveBeenCalledWith('media/shop-account/final/old.png');
 expect(t.raw.prepare("SELECT id FROM media WHERE id='shop-media'").get()).toBeDefined();
 expect(t.raw.prepare("SELECT id FROM media_versions WHERE id='shop-old'").get()).toBeUndefined();
 expect(await finish(bucket,id)).toBe('held');expect(bucket.delete).toHaveBeenCalledTimes(1);
});
it('旧版作成から90日以上でも旧版化から90日未満なら発見しない',async()=>{
 seed();t.raw.exec("UPDATE media_versions SET created_at='2020-01-01',superseded_at='2030-05-01T00:00:00Z'");
 expect(await discoverShopMediaCleanup(t.db,now)).toBeNull();
 expect(await discoverShopMediaCleanup(t.db,new Date('2030-07-29T23:59:59.999Z'))).toBeNull();
 expect(await discoverShopMediaCleanup(t.db,new Date('2030-07-30T00:00:00Z'))).not.toBeNull();
});
it('公開済み旧版は発見しない',async()=>{seed(true);expect(await discoverShopMediaCleanup(t.db,now)).toBeNull();});
it('担当者URLの参照は使用台帳が0件でも消さない',async()=>{
 const bucket=seed();t.raw.exec("INSERT INTO staff(id,line_account_id,name,display_name,profile_image_url) VALUES('staff','shop-account','s','s','https://example.test/media/shop-account/final/old.png')");
 const id=await discoverShopMediaCleanup(t.db,now);
 if(id)expect(await finish(bucket,id)).toBe('held');expect(bucket.delete).not.toHaveBeenCalled();
});
it('予約送信や配信履歴のJSON内固定キーも保持する',async()=>{
 const bucket=seed();t.raw.exec("INSERT INTO account_settings(key,value,line_account_id) VALUES('retention-fixture','{\"past\":\"media/shop-account/final/old.png\"}','shop-account')");
 const id=await discoverShopMediaCleanup(t.db,now);
 if(id)expect(await finish(bucket,id)).toBe('held');expect(bucket.delete).not.toHaveBeenCalled();
});
it('別の店が同じR2キーを持つと保持する',async()=>{
 const bucket=seed();t.raw.exec("INSERT INTO line_accounts(id,name,tenant_id,channel_id,channel_secret,channel_access_token) VALUES('shop-b','B','shop-tenant','b','s','t'); INSERT INTO media(id,line_account_id,kind,filename,mime_type,size_bytes,r2_key) VALUES('other-media','shop-b','image','other.png','image/png',1,'media/shop-account/final/old.png')");
 const id=await discoverShopMediaCleanup(t.db,now);if(id)expect(await finish(bucket,id)).toBe('held');expect(bucket.delete).not.toHaveBeenCalled();
 expect(t.raw.prepare("SELECT id FROM media WHERE id='other-media'").get()).toBeDefined();
});
it.each(['CREATE TABLE future_source(id TEXT,body TEXT)','ALTER TABLE staff ADD COLUMN future_photo TEXT','DROP TRIGGER shop_media_ref_staff_insert'])('未知schemaや不足guardなら開始不可: %s',async sql=>{
 const bucket=seed(),id=(await discoverShopMediaCleanup(t.db,now))!;t.raw.exec(sql);
 await expect(runShopMediaCleanup(t.db,bucket,id,now)).rejects.toThrow(/UNVERIFIED/);expect(bucket.delete).not.toHaveBeenCalled();
});
it('Freeの上限で中断しカーソルから再開する',async()=>{
 const bucket=seed(),id=(await discoverShopMediaCleanup(t.db,now))!;
 let result='continued';
 for(let i=0;i<40&&result==='continued';i++){
  const budget=purgeInvocationBudget(t.db,'free');result=await runShopMediaCleanup(budget.db,budget.bucket(bucket),id,now,budget);
  expect(budget.used).toBeLessThanOrEqual(20);expect(budget.r2Used).toBeLessThanOrEqual(1);
 }
 expect(result).toBe('done');
});
it('R2失敗で版を残し、次回同じキーを再試行する',async()=>{
 const bucket=seed(),id=(await discoverShopMediaCleanup(t.db,now))!;
 vi.mocked(bucket.delete).mockRejectedValueOnce(new Error('network'));
 expect(await finish(bucket,id)).toBe('failed');
 expect(t.raw.prepare("SELECT id FROM media_versions WHERE id='shop-old'").get()).toBeDefined();
 expect(await finish(bucket,id,new Date(now.getTime()+3600001))).toBe('done');
});
it('削除開始後はleaseが切れても新参照を拒否する',async()=>{
 const bucket=seed(),id=(await discoverShopMediaCleanup(t.db,now))!;
 vi.mocked(bucket.delete).mockRejectedValueOnce(new Error('network'));await finish(bucket,id);
 t.raw.exec("UPDATE shop_media_cleanup_jobs SET lease_expires_at='2000-01-01',state='manual'");
 expect(()=>t.raw.exec("INSERT INTO staff(id,line_account_id,name,display_name,profile_image_url) VALUES('s','shop-account','s','s','https://example.test/media/shop-account/final/old.png')")).toThrow('SHOP_MEDIA_DELETING');
});
it('ゴミ箱は30日待ち、復元で取消、既存アーカイブは対象外',async()=>{
 const bucket=seed();t.raw.exec("UPDATE media_versions SET r2_key='media/shop-account/final/new.png',superseded_at=NULL,scan_status='quarantined'");
 t.raw.exec("UPDATE shop_media_publication_history SET r2_key='media/shop-account/final/new.png'");
 await trashShopMedia(t.db,'shop-media','shop-account',null,new Date('2030-05-02T00:00:00Z'));
 expect(await discoverShopMediaCleanup(t.db,new Date('2030-05-31T23:59:59Z'))).toBeNull();
 const id=(await discoverShopMediaCleanup(t.db,now))!;expect(id).not.toBeNull();
 t.raw.exec("UPDATE media SET archived_at=NULL WHERE id='shop-media'");
 expect(await finish(bucket,id)).toBe('held');expect(bucket.delete).not.toHaveBeenCalled();
 t.raw.exec("UPDATE media SET archived_at='2020-01-01' WHERE id='shop-media'");
 expect(await discoverShopMediaCleanup(t.db,now)).toBeNull();
});
it('30日後の未採用の隔離素材だけ本体とR2を消す',async()=>{
 const bucket=seed();t.raw.exec("UPDATE media_versions SET r2_key='media/shop-account/final/new.png',superseded_at=NULL,scan_status='quarantined'");
 t.raw.exec("UPDATE shop_media_publication_history SET r2_key='media/shop-account/final/new.png'");
 await trashShopMedia(t.db,'shop-media','shop-account',null,new Date('2030-01-01T00:00:00Z'));
 expect(await finish(bucket,(await discoverShopMediaCleanup(t.db,now))!)).toBe('done');
 expect(t.raw.prepare("SELECT id FROM media WHERE id='shop-media'").get()).toBeUndefined();
});
it('OFF・未設定・不正planはDBにもR2にも触らない',async()=>{
 for(const env of [{},{SHOP_MEDIA_PURGE_ENABLED:'false',SHOP_MEDIA_PURGE_D1_PLAN:'free'},{SHOP_MEDIA_PURGE_ENABLED:'true'},{SHOP_MEDIA_PURGE_ENABLED:'true',SHOP_MEDIA_PURGE_D1_PLAN:'FREE'}]){
  expect(shopMediaPurgeEnabled(env)).toBe(false);await runShopMediaPurgeTick(env as Env['Bindings']);
 }
});
it.each(['messages_log','scheduled_chat_sends'])('履歴と予約の実テーブル %s を確認して消さない',async table=>{
 const bucket=seed();t.raw.exec("INSERT INTO friends(id,line_user_id,display_name) VALUES('friend','Ufriend','F')");
 if(table==='messages_log')t.raw.exec("INSERT INTO messages_log(id,friend_id,direction,message_type,content) VALUES('log','friend','outgoing','image','{\"originalContentUrl\":\"https://example.test/media/shop-account/final/old.png\"}')");
 else t.raw.exec("INSERT INTO scheduled_chat_sends(id,friend_id,staff_id,content,idempotency_key,scheduled_at,created_at,updated_at) VALUES('send','friend','staff','{\"originalContentUrl\":\"https://example.test/media/shop-account/final/old.png\"}','key','2031-01-01','2030-01-01','2030-01-01')");
 const id=await discoverShopMediaCleanup(t.db,now);if(id)expect(await finish(bucket,id)).toBe('held');expect(bucket.delete).not.toHaveBeenCalled();
});
it('走査済みの表に参照を後挿入したらrevisionで再確認する',async()=>{
 const bucket=seed(),id=(await discoverShopMediaCleanup(t.db,now))!;
 const budget=purgeInvocationBudget(t.db,'free');expect(await runShopMediaCleanup(budget.db,budget.bucket(bucket),id,now,budget)).toBe('continued');
 t.raw.exec("INSERT INTO account_settings(key,value,line_account_id) VALUES('late','media/shop-account/final/old.png','shop-account')");
 expect(await finish(bucket,id)).toBe('held');expect(bucket.delete).not.toHaveBeenCalled();
});
it('R2成功後DB確定が落ちても記録から再開する',async()=>{
 const bucket=seed(),id=(await discoverShopMediaCleanup(t.db,now))!;
 vi.mocked(bucket.delete).mockImplementationOnce(async()=>{t.raw.exec("CREATE TRIGGER fail_fixture BEFORE DELETE ON media_versions BEGIN SELECT RAISE(ABORT,'fixture'); END;");});
 expect(await finish(bucket,id)).toBe('failed');
 expect(t.raw.prepare("SELECT id FROM media_versions WHERE id='shop-old'").get()).toBeDefined();
 t.raw.exec('DROP TRIGGER fail_fixture');
 expect(await finish(bucket,id,new Date(now.getTime()+3600001))).toBe('done');
 expect(bucket.delete).toHaveBeenCalledTimes(1);
});
it('削除中のリッチメニュー画像の保存をDBで拒否する',async()=>{
 seed();t.raw.exec("INSERT INTO rich_menu_groups(id,account_id,name,chat_bar_text,size) VALUES('g','shop-account','G','M','large')");
 const id=(await discoverShopMediaCleanup(t.db,now))!;t.raw.prepare("UPDATE shop_media_cleanup_jobs SET state='deleting',destructive_started=1 WHERE id=?").run(id);
 expect(()=>t.raw.exec("INSERT INTO rich_menu_pages(id,group_id,order_index,name,alias_id,image_r2_key) VALUES('p','g',0,'P','alias','media/shop-account/final/old.png')")).toThrow('SHOP_MEDIA_DELETING');
});
it('superseded_atは差替えと同じtransactionで記録され、失敗時は残らない',()=>{
 seed();t.raw.exec("UPDATE media_versions SET superseded_at=NULL,r2_key='media/shop-account/final/new.png'");
 const transaction=t.raw.transaction(()=>{t.raw.exec("UPDATE media SET r2_key='media/shop-account/final/next.png' WHERE id='shop-media'");throw new Error('fixture');});
 expect(transaction).toThrow();expect(t.raw.prepare('SELECT superseded_at FROM media_versions').get()).toEqual({superseded_at:null});
 t.raw.exec("UPDATE media SET r2_key='media/shop-account/final/next.png' WHERE id='shop-media'");
 expect(t.raw.prepare('SELECT superseded_at FROM media_versions').get()).toEqual({superseded_at:expect.stringMatching(/Z$/)});
});
it('不正JSON・Unicode escapeに隠れた参照・500件以上を打ち切って未使用にしない',async()=>{
 const bucket=seed();const insert=t.raw.prepare("INSERT INTO account_settings(key,value,line_account_id) VALUES(?,?,'shop-account')");
 t.raw.transaction(()=>{for(let i=0;i<501;i++)insert.run(`fixture-${i}`,'unrelated');insert.run('last','{\"key\":\"media\\u002fshop-account\\u002ffinal\\u002fold.png\"}');})();
 const id=await discoverShopMediaCleanup(t.db,now);if(id)expect(await finish(bucket,id)).toBe('held');expect(bucket.delete).not.toHaveBeenCalled();
});
it('壊れたJSONがある場合は未使用にしない',async()=>{
 const bucket=seed();t.raw.exec("INSERT INTO account_settings(key,value,line_account_id) VALUES('bad','{\"image\":\"media/shop-account/final/old.png','shop-account')");
 const id=await discoverShopMediaCleanup(t.db,now);if(id)expect(await finish(bucket,id)).toBe('held');expect(bucket.delete).not.toHaveBeenCalled();
});
it('別店の所有を名乗るjobは期限後でも消さない',async()=>{
 const bucket=seed(),id=(await discoverShopMediaCleanup(t.db,now))!;t.raw.prepare("UPDATE shop_media_cleanup_jobs SET line_account_id='other' WHERE id=?").run(id);
 expect(await finish(bucket,id)).toBe('held');expect(bucket.delete).not.toHaveBeenCalled();
});
it('重なる起動ではleaseを1つだけ取得する',async()=>{
 const bucket=seed(),id=(await discoverShopMediaCleanup(t.db,now))!;
 const results=await Promise.all([runShopMediaCleanup(t.db,bucket,id,now),runShopMediaCleanup(t.db,bucket,id,now)]);
 expect(results).toContain('held');expect(bucket.delete).not.toHaveBeenCalled();
 expect(await finish(bucket,id)).toBe('done');expect(bucket.delete).toHaveBeenCalledTimes(1);
});
it('旧形式の保留候補が後続の対象を飢餓にしない',async()=>{
 seed();t.raw.exec("UPDATE media_versions SET r2_key='legacy/old.png'; UPDATE shop_media_publication_history SET r2_key='legacy/old.png'");
 expect(await discoverShopMediaCleanup(t.db,now)).toBeNull();
 expect(t.raw.prepare('SELECT state,last_error FROM shop_media_cleanup_jobs').get()).toEqual({state:'manual',last_error:'SHOP_MEDIA_KEYS_UNVERIFIED'});
 expect(await discoverShopMediaCleanup(t.db,now)).toBeNull();
 expect(t.raw.prepare('SELECT count(*) n FROM shop_media_cleanup_jobs').get()).toEqual({n:1});
});

it('公開履歴が不明な既存版はpublished_atの有無によらず保持する',async()=>{
 seed();t.raw.exec('DELETE FROM shop_media_publication_history');
 expect(await discoverShopMediaCleanup(t.db,now)).toBeNull();
});
it('参照が消えても過去の公開有無が不明な版を削除しない',async()=>{
 seed();const job=await discoverShopMediaCleanup(t.db,now);t.raw.prepare("UPDATE shop_media_cleanup_jobs SET state='scanning' WHERE id=?").run(job);t.raw.exec("INSERT INTO account_settings(key,value,line_account_id) VALUES('past','media/shop-account/final/old.png','shop-account'); DELETE FROM account_settings WHERE key='past'");
 expect(await discoverShopMediaCleanup(t.db,now)).toBeNull();
 expect(t.raw.prepare('SELECT state FROM shop_media_publication_history').get()).toEqual({state:'unknown'});
});
it('無関係な角括弧の通常文は削除中でも保存できる',async()=>{
 const bucket=seed(),id=(await discoverShopMediaCleanup(t.db,now))!;
 vi.mocked(bucket.delete).mockRejectedValueOnce(new Error('network'));await finish(bucket,id);
 expect(()=>t.raw.exec("INSERT INTO friends(id,line_user_id,display_name) VALUES('bracket','Ubracket','[VIP] test')")).not.toThrow();
});

import {retryShopMediaCleanup} from './shop-media-retry.js';
it('manualから同じキーだけ再開し、別店は再開できない',async()=>{
 const bucket=seed(),id=(await discoverShopMediaCleanup(t.db,now))!;
 vi.mocked(bucket.delete).mockRejectedValue(new Error('network'));
 for(let i=0;i<3;i++)expect(await finish(bucket,id,new Date(now.getTime()+3600001*i))).toBe('failed');
 expect(t.raw.prepare('SELECT state,destructive_started FROM shop_media_cleanup_jobs').get()).toEqual({state:'manual',destructive_started:1});
 expect(await retryShopMediaCleanup(t.db,id,'other')).toBe(false);
 expect(await retryShopMediaCleanup(t.db,id,'shop-account')).toBe(true);
 vi.mocked(bucket.delete).mockResolvedValue(undefined);
 expect(await finish(bucket,id)).toBe('done');
});
it('通知設定がなくても破壊開始済みの処理を完了できる',async()=>{
 const bucket=seed(),id=(await discoverShopMediaCleanup(t.db,now))!;
 vi.mocked(bucket.delete).mockRejectedValueOnce(new Error('network'));await finish(bucket,id);
 t.raw.exec("UPDATE shop_media_cleanup_jobs SET next_attempt_at='2000-01-01';UPDATE media_versions SET superseded_at='2000-01-01' WHERE 0");
 // Tickの時刻にも90日を満たすfixture。破壊後は対象の日時は変更しない。
 vi.useFakeTimers();vi.setSystemTime(new Date('2031-01-01'));
 try{await runShopMediaPurgeTick({DB:t.db,IMAGES:bucket,SHOP_MEDIA_PURGE_ENABLED:'true',SHOP_MEDIA_PURGE_D1_PLAN:'paid'} as Env['Bindings']);}
 finally{vi.useRealTimers();}
 expect(t.raw.prepare('SELECT state FROM shop_media_cleanup_jobs').get()).toEqual({state:'done'});
});
it('普通のverified版も未公開と確認できればゴミ箱30日後に消す',async()=>{
 const bucket=seed();t.raw.exec("UPDATE media_versions SET r2_key='media/shop-account/final/new.png',superseded_at=NULL;UPDATE shop_media_publication_history SET r2_key='media/shop-account/final/new.png'");
 await trashShopMedia(t.db,'shop-media','shop-account',null,new Date('2030-01-01'));
 expect(await finish(bucket,(await discoverShopMediaCleanup(t.db,now))!)).toBe('done');
});

import {publishShopMediaTokens} from './shop-media-publication-tokens.js';
import {markShopMediaPublished} from './shop-media-publication.js';
it('削除確定で履歴を片付け、完了後の保存は許し送信・配布で削除済みキーを拒否する',async()=>{
 const bucket=seed(),id=(await discoverShopMediaCleanup(t.db,now))!;
 expect(await finish(bucket,id)).toBe('done');
 expect(t.raw.prepare('SELECT count(*) n FROM shop_media_publication_history').get()).toEqual({n:0});
 expect(t.raw.prepare('SELECT count(*) n FROM shop_media_reference_tokens').get()).toEqual({n:0});
 await expect(markShopMediaPublished(t.db,'media/shop-account/final/old.png')).rejects.toThrow('SHOP_MEDIA_DELETED_REFERENCE');
 expect(()=>t.raw.exec("INSERT INTO account_settings(key,value,line_account_id) VALUES('late-done','https://example.test/images/media/shop-account/final/old.png','shop-account')")).not.toThrow();
 await expect(publishShopMediaTokens(t.db,'https://example.test/images/media/shop-account/final/old%2epng')).rejects.toThrow('SHOP_MEDIA_DELETED_REFERENCE');
});
it('案内文の直接URLも削除中は保存できない',async()=>{
 const bucket=seed(),id=(await discoverShopMediaCleanup(t.db,now))!;
 vi.mocked(bucket.delete).mockRejectedValueOnce(new Error('network'));await finish(bucket,id);
 expect(()=>t.raw.exec("INSERT INTO ai_settings(account_id,handoff_message) VALUES('shop-account','確認 https://example.test/images/media/shop-account/final/old.png')")).toThrow('SHOP_MEDIA_DELETING');
});
it('パーセント表現の参照も履歴に残し、参照を消しても保持する',async()=>{
 seed();const job=await discoverShopMediaCleanup(t.db,now);t.raw.prepare("UPDATE shop_media_cleanup_jobs SET state='scanning' WHERE id=?").run(job);t.raw.exec("INSERT INTO account_settings(key,value,line_account_id) VALUES('encoded','https://example.test/images/%6dedia/shop-account/final/old.png','shop-account');DELETE FROM account_settings WHERE key='encoded'");
 expect(t.raw.prepare('SELECT state FROM shop_media_publication_history').get()).toEqual({state:'unknown'});
 expect(await discoverShopMediaCleanup(t.db,now)).toBeNull();
});

it.each([
 'https://shop.example/social-media/images/media/shop-account/final/old.png',
 'https://example.test/media/images/media/shop-account/final/old.png',
 'https://example.test/multimedia/images/media/shop-account/final/old.png',
 '地図はこちらhttps://example.test/images/media/shop-account/final/old.pngです',
 '画像（https://example.test/images/media/shop-account/final/old.png）',
 '【画像】https://example.test/images/media/shop-account/final/old.png。',
 'https://example.test/images/media/shop-account/final/old.png、次',
 'https://example.test/images/media/shop-account/final/old.png　次',
])('日本語に接したURLも履歴と削除済みの拒否に反映する: %s',async text=>{
 seed();const job=await discoverShopMediaCleanup(t.db,now);t.raw.prepare("UPDATE shop_media_cleanup_jobs SET state='scanning' WHERE id=?").run(job);
 t.raw.prepare("INSERT INTO account_settings(key,value,line_account_id) VALUES('jp',?,'shop-account')").run(text);
 expect(t.raw.prepare('SELECT state FROM shop_media_publication_history').get()).toEqual({state:'unknown'});
 t.raw.exec("DELETE FROM account_settings WHERE key='jp'; INSERT INTO shop_media_deleted_tokens VALUES('media/shop-account/final/old.png')");
 await expect(publishShopMediaTokens(t.db,text)).rejects.toThrow('SHOP_MEDIA_DELETED_REFERENCE');
});

it('4KBの区切りをまたぐパーセント表現のキーも保持する',async()=>{
 seed();const job=await discoverShopMediaCleanup(t.db,now);t.raw.prepare("UPDATE shop_media_cleanup_jobs SET state='scanning' WHERE id=?").run(job);const text='x '.repeat(2044)+'画像（https://example.test/images/%6dedia/shop-account/final/old.png）';
 t.raw.prepare("INSERT INTO account_settings(key,value,line_account_id) VALUES('chunk',?,'shop-account')").run(text);
 expect(t.raw.prepare('SELECT state FROM shop_media_publication_history').get()).toEqual({state:'unknown'});
});
it('封鎖の後にprimaryを再走査し、遅れて見つかった参照ならR2へ触らず戻す',async()=>{
 const bucket=seed(),id=(await discoverShopMediaCleanup(t.db,now))!;
 expect(await runShopMediaCleanup(t.db,bucket,id,now)).toBe('continued');
 expect(t.raw.prepare('SELECT state,destructive_started FROM shop_media_cleanup_jobs WHERE id=?').get(id)).toEqual({state:'deleting',destructive_started:0});
 expect(bucket.delete).not.toHaveBeenCalled();
 // 過去ログの遅延書込みは拒否しないが、再走査で見つかれば保守的に保持する。
 t.raw.exec("INSERT INTO friends(id,line_user_id,display_name) VALUES('late','Ulate','late');INSERT INTO messages_log(id,friend_id,direction,message_type,content) VALUES('late','late','outgoing','text','media/shop-account/final/old.png')");
 expect(await finish(bucket,id)).toBe('held');expect(bucket.delete).not.toHaveBeenCalled();
 expect(t.raw.prepare('SELECT state,destructive_started FROM shop_media_cleanup_jobs WHERE id=?').get(id)).toEqual({state:'pending',destructive_started:0});
});
it('封鎖中はメニューの直接URLも拒否し、関係ない名前の更新は妨げない',async()=>{
 const bucket=seed(),id=(await discoverShopMediaCleanup(t.db,now))!;
 t.raw.exec("INSERT INTO menus(id,line_account_id,name,duration_minutes,base_price) VALUES('menu','shop-account','before',30,0)");
 await runShopMediaCleanup(t.db,bucket,id,now);
 expect(()=>t.raw.prepare('UPDATE menus SET image_url=? WHERE id=?').run('https://image.test/images/media/shop-account/final/old.png','menu')).toThrow('SHOP_MEDIA_DELETING');
 expect(()=>t.raw.exec("UPDATE menus SET name='after' WHERE id='menu'")).not.toThrow();
});

it('triggerの名前が同じでも本文の欠落を検出する',async()=>{
 t.raw.exec("DROP TRIGGER shop_media_ref_staff_insert; CREATE TRIGGER shop_media_ref_staff_insert BEFORE INSERT ON staff BEGIN SELECT 1; END;");
 await expect(assertShopMediaCoverage(t.db)).rejects.toThrow('SHOP_MEDIA_FENCE_UNVERIFIED');
});
it('ログ内の部分percentキー old%2epng を再走査で保持する',async()=>{
 const bucket=seed(),id=(await discoverShopMediaCleanup(t.db,now))!;
 t.raw.exec("INSERT INTO friends(id,line_user_id,display_name) VALUES('encoded-log','Uencoded','test');INSERT INTO messages_log(id,friend_id,direction,message_type,content) VALUES('encoded-log','encoded-log','outgoing','text','https://example.test/images/media/shop-account/final/old%2epng')");
 expect(await finish(bucket,id)).toBe('held');expect(bucket.delete).not.toHaveBeenCalled();
});
it('削除中でも他店の不正JSONは対象キーを含まなければ拒否しない',async()=>{
 seed();const id=await discoverShopMediaCleanup(t.db,now);t.raw.prepare("UPDATE shop_media_cleanup_jobs SET state='deleting' WHERE id=?").run(id);
 t.raw.exec("INSERT INTO line_accounts(id,name,tenant_id,channel_id,channel_secret,channel_access_token) VALUES('other','Other','shop-tenant','other','s','t'); INSERT INTO automation_definitions(id,line_account_id,name) VALUES('a','other','A'); INSERT INTO automation_versions(id,automation_id,version_number,trigger_type) VALUES('v','a',1,'manual')");
 expect(()=>t.raw.exec("INSERT INTO automation_runs(id,line_account_id,automation_id,automation_version_id,source_event_id,idempotency_key,execution_plan_json) VALUES('other','other','a','v','e','i','invalid-json')")).not.toThrow();
});
it('親の復元で旧版ジョブは取り消さず、親のtokensに版IDを含める',async()=>{
 seed();const version=await discoverShopMediaCleanup(t.db,now);
 await trashShopMedia(t.db,'shop-media','shop-account',null,new Date('2030-01-01'));
 const parent=await discoverShopMediaCleanup(t.db,now);
 const row=t.raw.prepare('SELECT tokens_json FROM shop_media_cleanup_jobs WHERE id=?').get(parent) as {tokens_json:string};
 expect(JSON.parse(row.tokens_json)).toContain('shop-old');
 t.raw.exec("UPDATE media SET archived_at=NULL WHERE id='shop-media'");
 expect(t.raw.prepare('SELECT state FROM shop_media_cleanup_jobs WHERE id=?').get(version)).toEqual({state:'pending'});
 expect(t.raw.prepare('SELECT state FROM shop_media_cleanup_jobs WHERE id=?').get(parent)).toEqual({state:'canceled'});
});
