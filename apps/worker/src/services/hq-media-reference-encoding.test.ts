import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
import {createTestD1,type SqliteD1} from '../test-utils/d1-sqlite.js';
import {enqueueHqMediaCleanup,runHqMediaCleanupJob} from './hq-media-cleanup.js';
import {createReferenceScan} from './hq-media-reference-scan.js';

/*
 * 統括の素材の定期の片付けが、書き方の違う参照や紐付けの無いフォームを見落とさない。
 * 本番と同じく、R2 のキーはメディアIDと別の UUID にする（IDの文字ではキーを拾えない）。
 */
let t:SqliteD1,bucket:R2Bucket;
const now=new Date('2030-04-01'),key='private/hq-media/scoped/3f2a9c1e-7b4d-4e8a-9c0f-1a2b3c4d5e6f.png';
const lower=(value:string)=>encodeURIComponent(value).replace(/%[0-9A-F]{2}/g,code=>code.toLowerCase());
beforeEach(()=>{
 t=createTestD1({foreignKeys:true});
 t.raw.exec("INSERT INTO tenants(id,name) VALUES('scoped','fixture')");
 t.raw.prepare("INSERT INTO media(id,kind,filename,mime_type,size_bytes,r2_key) VALUES('original','image','fixture','image/png',1,?)").run(key);
 t.raw.exec("INSERT INTO hq_media(id,tenant_id,media_id,source) VALUES('hqm-original','scoped','original','upload');INSERT INTO hq_media_trash(hq_media_id,tenant_id,deleted_at,reason) VALUES('hqm-original','scoped','2030-01-01','manual')");
 t.raw.exec("INSERT INTO line_accounts(id,tenant_id,channel_id,name,channel_access_token,channel_secret) VALUES('shop','scoped','channel','fixture','','')");
 bucket={delete:vi.fn(async()=>{}),head:vi.fn(async()=>null),get:vi.fn(async()=>null),list:vi.fn(async()=>({objects:[],truncated:false}))} as unknown as R2Bucket;
});
afterEach(()=>t.raw.close());
async function run(){
 const id=await enqueueHqMediaCleanup(t.db,{tenantId:'scoped',mediaId:'original',kind:'media',subjectId:'hqm-original',keys:[key]});
 for(let i=0;i<100;i++){const result=await runHqMediaCleanupJob(t.db,bucket,id,now);if(result!=='continued')return result;}
 throw new Error('not finished');
}
function templateVersion(definition:string){
 t.raw.exec("INSERT INTO hq_templates(id,tenant_id,template_type,name) VALUES('template','scoped','template','fixture')");
 t.raw.prepare("INSERT INTO hq_template_versions(id,tenant_id,template_id,version,definition_json,content_hash) VALUES('v','scoped','template',1,?,'fixture')").run(definition);
}
function form(columns:{og_image_url?:string;on_submit_message_content?:string},linked:boolean){
 t.raw.prepare("INSERT INTO forms(id,name,fields,og_image_url,on_submit_message_content) VALUES('f','fixture','[]',?,?)").run(columns.og_image_url??null,columns.on_submit_message_content??null);
 if(linked)t.raw.exec("INSERT INTO form_accounts(form_id,line_account_id) VALUES('f','shop')");
}

describe('統括の素材の片付け：書き方の違い', () => {
 it('使っていなければ消す（対照）',async()=>{
  expect(await run()).toBe('done');expect(bucket.delete).toHaveBeenCalled();
 });
 it.each([
  ['大文字の %2F',(value:string)=>encodeURIComponent(value)],
  ['小文字の %2f',lower],
 ])('%s で書いた参照を見つけて保留する',async(_label,encode)=>{
  templateVersion(JSON.stringify({image:`https://example.test/images/${encode(key)}`}));
  expect(await run()).toBe('held');expect(bucket.delete).not.toHaveBeenCalled();
 });
 it('JSON ではない文字の中の \\/ を見つけて保留する',async()=>{
  form({on_submit_message_content:`画像: https:\\/\\/example.test\\/images\\/${key.replaceAll('/','\\/')}`},true);
  expect(await run()).toBe('held');expect(bucket.delete).not.toHaveBeenCalled();
 });
 it('JSON の中の \\/ も保留する（対照）',async()=>{
  form({on_submit_message_content:JSON.stringify({url:key}).replaceAll('/','\\/')},true);
  expect(await run()).toBe('held');expect(bucket.delete).not.toHaveBeenCalled();
 });
});

describe('統括の素材の片付け：紐付けの無いフォーム', () => {
 it('どのアカウントにも紐付いていないフォームの参照も保留する',async()=>{
  form({og_image_url:`https://example.test/images/${key}`},false);
  expect(await run()).toBe('held');expect(bucket.delete).not.toHaveBeenCalled();
 });
 it('ほかの店のアカウントに紐付いたフォームは見ない（対照）',async()=>{
  t.raw.exec("INSERT INTO tenants(id,name) VALUES('other','fixture');INSERT INTO line_accounts(id,tenant_id,channel_id,name,channel_access_token,channel_secret) VALUES('other-shop','other','channel-2','fixture','','')");
  form({og_image_url:`https://example.test/images/${key}`},false);
  t.raw.exec("INSERT INTO form_accounts(form_id,line_account_id) VALUES('f','other-shop')");
  expect(await run()).toBe('done');
 });
});

describe('削除中の書き込みの見張りが使う文字', () => {
 it('小文字の %2f と \\/ の書き方も見張りの文字に入る',async()=>{
  const scan=await createReferenceScan(t.db,{jobId:'j',tenantId:'scoped',mediaId:'original',keys:[key],identity:true});
  expect(scan.tokens).toEqual(expect.arrayContaining([key,encodeURIComponent(key),lower(key),key.replaceAll('/','\\/')]));
 });
});
