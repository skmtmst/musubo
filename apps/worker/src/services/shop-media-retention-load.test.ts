import {publishShopMediaTokens} from './shop-media-publication-tokens.js';
import {expect,it} from 'vitest';
import {createTestD1} from '../test-utils/d1-sqlite.js';

it('完了・未公開・削除済みキー各1万件でも送信前に画像1000件を索引で記録する',async()=>{
 const t=createTestD1();
 try{
  t.raw.exec("INSERT INTO friends(id,line_user_id,display_name) VALUES('load-friend','Uload','load')");
  const history=t.raw.prepare("INSERT INTO shop_media_publication_history VALUES(?,?,?,'unpublished','2030-01-01')");
  const done=t.raw.prepare("INSERT INTO shop_media_cleanup_jobs(id,line_account_id,tenant_id,media_id,kind,subject_id,generation,tokens_json,keys_json,next_attempt_at,state) VALUES(?,'a','t',?,'version',?,'g',?,?,'2030-01-01','done')");
  const tombstone=t.raw.prepare('INSERT INTO shop_media_deleted_tokens VALUES(?)');
  const keys:string[]=[];
  t.raw.transaction(()=>{for(let i=0;i<10000;i++){
   const id=crypto.randomUUID(),media=crypto.randomUUID(),key=`media/a/final/${crypto.randomUUID()}.png`;keys.push(key);
   history.run(id,media,key);
   const deletedKey=`media/a/final/${crypto.randomUUID()}.png`,deletedId=crypto.randomUUID();
   done.run(deletedId,crypto.randomUUID(),deletedId,JSON.stringify([deletedKey]),JSON.stringify([deletedKey]));
   tombstone.run(deletedKey);
  }})();
  const insert=t.raw.prepare("INSERT INTO messages_log(id,friend_id,direction,message_type,content) VALUES(?,'load-friend','outgoing','image',?)");
  const started=performance.now();
  for(let i=0;i<1000;i++){const content=JSON.stringify({originalContentUrl:`https://example.test/images/${keys[i]}`});await publishShopMediaTokens(t.db,content);insert.run(crypto.randomUUID(),content);}
  const milliseconds=performance.now()-started;
  console.info('shop retention load: 1000 image writes, 10000 history/jobs/tombstones',Math.round(milliseconds),'ms');
  expect(milliseconds).toBeLessThan(5000);
  expect(t.raw.prepare("SELECT count(*) n FROM shop_media_publication_history WHERE state='published'").get()).toEqual({n:1000});
  expect(t.raw.prepare("SELECT count(*) n FROM shop_media_publication_history WHERE state='unpublished'").get()).toEqual({n:9000});
 }finally{t.raw.close();}
},30000);

it.each([{words:7000,limit:5000},{words:21000,limit:10000}])('長文 $words 語のURLを取りこぼさず制限時間内に記録する',async({words,limit})=>{
 const t=createTestD1();
 try{
  t.raw.exec("INSERT INTO friends(id,line_user_id,display_name) VALUES('long-friend','Ulong','load');INSERT INTO shop_media_publication_history VALUES('v','m','media/a/final/long.png','unpublished','2030-01-01')");
  const content='ordinary words '.repeat(words)+'画像（https://example.test/images/media/a/final/long.png）';
  const started=performance.now();
  await publishShopMediaTokens(t.db,content);
  t.raw.prepare("INSERT INTO messages_log(id,friend_id,direction,message_type,content) VALUES('long','long-friend','outgoing','text',?)").run(content);
  expect(performance.now()-started).toBeLessThan(limit);
  expect(t.raw.prepare("SELECT state FROM shop_media_publication_history WHERE version_id='v'").get()).toEqual({state:'published'});
 }finally{t.raw.close();}
},15000);
