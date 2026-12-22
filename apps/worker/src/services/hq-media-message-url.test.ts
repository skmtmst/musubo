import { describe, expect, it } from 'vitest';
import { Hono } from 'hono';
import type { Env } from '../worker-env.js';
import { hqMediaMessageBoundary } from '../middleware/hq-media-message-boundary.js';
import { parseBroadcastMessageParts } from '../features/broadcasts/broadcast-message-set.js';
import { buildMessage } from './line-message.js';
import { assertNoHqMediaPreview, hqMediaPreviewUrls, replaceHqMediaPreviewUrls } from './hq-media-message-url.js';
function authenticatedApp() {
 const app=new Hono<Env>();
 app.use('*',async(c,next)=>{c.set('staff',{id:'synthetic',role:'admin',name:'synthetic',tenantId:'synthetic',readOnly:false});await next();});
 return app;
}
const preview='https://worker.test/api/hq/media/hqm-test/content';
describe('LINE用本文の見本URL境界',()=>{
 it.each(['image','video','text','flex'])('%s の旧形式も送信前に拒否する',messageType=>{
   expect(()=>parseBroadcastMessageParts({messageType,messageContent:JSON.stringify({originalContentUrl:preview,previewImageUrl:preview})})).toThrow(/見本URL/);
   expect(()=>buildMessage(messageType,preview)).toThrow(/見本URL/);
 });
 it('入れ子のJSON・percent encoding・相対URLを検出し、公開URLは許す',()=>{
   expect(hqMediaPreviewUrls({messageBubblesJson:JSON.stringify([{content:{flexJson:JSON.stringify({url:preview})}}])})).toEqual([preview]);
   expect(()=>assertNoHqMediaPreview('https://worker.test/api/%68q/media/a/content')).toThrow();
   expect(()=>assertNoHqMediaPreview('/api/hq/media/a/content')).toThrow();
   expect(()=>assertNoHqMediaPreview('https://worker.test/images/hq-media-published/a.png')).not.toThrow();
   const input={bubbles:JSON.stringify({content:JSON.stringify({url:preview})}),unchanged:'そのまま'};
   const value=replaceHqMediaPreviewUrls(input,new Map([[preview,'https://worker.test/images/hq-media-published/a.png']]));
   expect(value.unchanged).toBe('そのまま');expect(()=>assertNoHqMediaPreview(value)).not.toThrow();
 });
 it.each(['/api/broadcasts','/api/scenarios/x/steps','/api/reminders','/api/templates','/api/hq/broadcasts/x/test-send'])('未知を含む保存入口 %s を422で閉じる',async path=>{
   const app=authenticatedApp();let saved=false;app.use('*',hqMediaMessageBoundary);app.post('*',c=>{saved=true;return c.json({success:true});});
   const response=await app.request(path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({messageContent:JSON.stringify({originalContentUrl:preview})})});
   expect(response.status).toBe(422);expect(saved).toBe(false);
 });
});

 it('Content-Type がJSONでなくても見本URLの保存を拒否する',async()=>{
   const app=authenticatedApp();app.use('*',hqMediaMessageBoundary);app.post('*',c=>c.json({success:true}));
   expect((await app.request('/api/templates',{method:'POST',headers:{'Content-Type':'text/plain'},body:JSON.stringify({messageContent:preview})})).status).toBe(422);
 });

it('S2: 管理画面のエラー報告・問い合わせ・チャットは見本URLが本文にあっても妨げない',async()=>{
 const {clientErrors}=await import('../routes/client-errors.js');
 const app=authenticatedApp();app.use('*',async(c,next)=>{c.set('staff',{id:'synthetic',role:'admin',name:'synthetic',tenantId:'synthetic',readOnly:false});await next();});app.use('*',hqMediaMessageBoundary);app.route('/',clientErrors);
 app.post('/api/hq/support/requests',c=>c.json({success:true},201));app.post('/api/chats/messages',c=>c.json({success:true},201));
 for(const path of ['/api/client-errors','/api/hq/support/requests','/api/chats/messages']){
   const response=await app.request(path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({message:`読めません: ${preview}`})},{} as Env['Bindings']);
   expect(response.status).toBeGreaterThanOrEqual(200);expect(response.status).toBeLessThan(300);
 }
});
it('S2: 1MBを超える本文はJSON解析前に413で止め、宣言済みの巨大ストリームを読まない',async()=>{
 const app=authenticatedApp();app.use('*',hqMediaMessageBoundary);app.post('*',c=>c.json({success:true}));
 let reads=0;const body=new ReadableStream<Uint8Array>({pull(controller){reads++;controller.enqueue(new TextEncoder().encode('{}'));controller.close();}},{highWaterMark:0});
 const request=new Request('https://worker.test/api/templates',{method:'POST',headers:{'Content-Type':'application/json','Content-Length':String(1024*1024+1)},body,duplex:'half'} as RequestInit);
 const response=await app.request(request);expect(response.status).toBe(413);expect(reads).toBe(0);
});

it('S2: 長さの宣言が無いストリームも超過したチャンクで止め、続きを読まない',async()=>{
 const app=authenticatedApp();app.use('*',hqMediaMessageBoundary);app.post('*',c=>c.json({success:true}));
 let reads=0;const body=new ReadableStream<Uint8Array>({pull(controller){reads++;controller.enqueue(new Uint8Array(1024*1024+1));}},{highWaterMark:0});
 const response=await app.request(new Request('https://worker.test/api/templates',{method:'POST',body,duplex:'half'} as RequestInit));
 expect(response.status).toBe(413);expect(reads).toBe(1);
});

it('本文なしの送信操作はJSON本文を作らず、後続の認可・送信へ渡す',async()=>{
 const {inputJsonBoundary}=await import('../lib/input-errors.js');
 const app=authenticatedApp();app.use('*',hqMediaMessageBoundary);app.post('/api/broadcasts/:id/send',inputJsonBoundary(),c=>c.json({bodyAbsent:c.req.raw.body===null}));
 const response=await app.request('/api/broadcasts/id/send',{method:'POST',headers:{'Content-Type':'application/json'}});
 expect(response.status).toBe(200);expect(await response.json()).toEqual({bodyAbsent:true});
});

it.each([
 ['POST','/api/friend-add-rules/drafts',{definition:{messageText:preview}}],
 ['PUT','/api/automation-drafts/draft-1',{actions:[{type:'send_message',params:{text:preview}}]}],
 ['POST','/api/line-notifications/customer-definitions',{config:{lineTemplate:[{type:'text',text:preview}]}}],
 ['PUT','/api/ec-commerce/settings/ec.order.confirmed',{imageUrl:preview}],
] as const)('T1: %s %s は保存処理へ渡す前に拒否する',async(method,path,body)=>{
 const app=authenticatedApp();const saved:unknown[]=[];
 app.use('/api/*',hqMediaMessageBoundary);
 app.on(method,path,async c=>{saved.push(await c.req.json());return c.json({success:true},201);});
 const response=await app.request(path,{method,headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
 expect({status:response.status,saved}).toEqual({status:422,saved:[]});
});

it('T1: multipartは本文を消費せず後続へ渡す', async () => {
 const app=authenticatedApp();app.use('/api/*',hqMediaMessageBoundary);
 app.post('/api/synthetic-upload',async c=>c.json({value:(await c.req.formData()).get('message')}));
 const form=new FormData();form.set('message',preview);
 const response=await app.request('/api/synthetic-upload',{method:'POST',body:form});
 expect(response.status).toBe(200);expect(await response.json()).toEqual({value:preview});
});
it('T1: 独自上限のJSONアップロードは1MBを超えても本文を保持する', async () => {
 const app=authenticatedApp();app.use('/api/*',hqMediaMessageBoundary);
 app.post('/api/hq/media',async c=>c.json({length:(await c.req.json<{data:string}>()).data.length}));
 const response=await app.request('/api/hq/media',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({data:'x'.repeat(1024*1024+1)})});
 expect(response.status).toBe(200);expect(await response.json()).toEqual({length:1024*1024+1});
});

it('U1: 匿名のSlack eventsは見本URLの引用を通知できる', async () => {
 const app=new Hono<Env>();app.use('/api/*',hqMediaMessageBoundary);
 app.post('/api/integrations/slack/events',c=>c.json({ok:true}));
 const response=await app.request('/api/integrations/slack/events',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({event:{text:preview}})});
 expect(response.status).toBe(200);
});

it.each([
 '/api/integrations/codex-slack/events','/api/integrations/slack/events',
 '/api/integrations/ai-loop/reports','/api/internal/deployments/events',
 '/api/integrations/stripe/webhook','/api/booking/stripe-test/webhook',
 '/api/booking/pass-payments/webhook','/api/hq/billing/webhook',
 '/api/instagram/webhook','/api/meet-callback','/api/conversions/ingest/synthetic',
 '/api/integrations/eccube/events','/api/restaurant-test/delivery/webhooks/synthetic',
])('U1: 担当者が付いても外部通知 %s の本文と独自上限を保つ', async path => {
 const app=authenticatedApp();app.use('/api/*',hqMediaMessageBoundary);
 app.post('*',async c=>c.json(await c.req.json()));
 const body={text:preview,padding:'x'.repeat(1024*1024+1)};
 const response=await app.request(path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
 expect(response.status).toBe(200);expect(await response.json()).toEqual(body);
});
it.each(['/api/liff/synthetic','/api/new-public-hook'])('U1: 担当者なしの公開入口 %s を読み替えない',async path=>{
 const app=new Hono<Env>();app.use('/api/*',hqMediaMessageBoundary);
 app.post('*',async c=>c.json(await c.req.json()));
 const body={text:preview,padding:'x'.repeat(1024*1024+1)};
 const response=await app.request(path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
 expect(response.status).toBe(200);expect(await response.json()).toEqual(body);
});
it.each([
 '/API/HQ/MEDIA/synthetic/content',
 '/api/%68q/media/synthetic/content',
 '/api%2fhq%2fmedia%2fsynthetic%2fcontent',
 '/api/other/../hq/media/synthetic/content',
])('U1 LOW: 事前判定でもエンコード済み見本 %s を逃さない',async url=>{
 const app=authenticatedApp();app.use('/api/*',hqMediaMessageBoundary);app.post('*',c=>c.json({ok:true}));
 const response=await app.request('/api/synthetic-save',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({content:url})});
 expect(response.status).toBe(422);
});
it('U1 LOW: JSONのUnicode・多重slash escapeも事前判定で逃さない',async()=>{
 const app=authenticatedApp();app.use('/api/*',hqMediaMessageBoundary);app.post('*',c=>c.json({ok:true}));
 for(const body of ['{"content":"\\u002fapi\\u002fhq\\u002fmedia\\u002fsynthetic\\u002fcontent"}',JSON.stringify({content:JSON.stringify({url:preview}).replaceAll('/','\\/')})]){
  const response=await app.request('/api/synthetic-save',{method:'POST',headers:{'Content-Type':'application/json'},body});expect(response.status).toBe(422);
 }
});

it.each([
 'https://w.test\\api\\hq\\media\\hqm-1\\content',
 'https://w.test/api/hq/me\ndia/hqm-1/content',
])('LOW: WHATWG正規化で見本になるURL %s を保存前に拒否する',async url=>{
 expect(()=>assertNoHqMediaPreview(url)).toThrow();
 const app=authenticatedApp();app.use('/api/*',hqMediaMessageBoundary);
 const saved:unknown[]=[];app.post('*',async c=>{saved.push(await c.req.json());return c.json({ok:true});});
 const response=await app.request('/api/synthetic-save',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({content:url})});
 expect.soft(response.status).toBe(422);expect(saved).toEqual([]);
});

it.each([
 '/api/integrations/google-calendar/connect','/api/integrations/google-sheets/target',
 '/api/integrations/tiktok-pnl/sync','/api/integrations/slack/actions',
 '/api/integrations/new-line-message',
])('LOW: 担当者の連携操作 %s は対象になり、通常JSONは通る',async path=>{
 const {lineMessageBoundaryExclusion,matchesLineMessageSaveRoute}=await import('../middleware/line-message-save-routes.js');
 expect(lineMessageBoundaryExclusion('POST',path)).toBeUndefined();expect(matchesLineMessageSaveRoute('POST',path)).toBe(true);
 const app=authenticatedApp();app.use('/api/*',hqMediaMessageBoundary);app.post('*',async c=>c.json(await c.req.json()));
 const normal={accountId:'synthetic',url:'https://worker.test/images/synthetic.png'};
 const response=await app.request(path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(normal)});
 expect(response.status).toBe(200);expect(await response.json()).toEqual(normal);
 const rejected=await app.request(path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({content:preview})});expect(rejected.status).toBe(422);
});

it.each([
 ['POST', '/api/broadcasts'], ['PUT', '/api/broadcasts/synthetic'],
 ['POST', '/api/scenarios/synthetic/steps'], ['PUT', '/api/scenarios/synthetic/steps/synthetic'],
 ['POST', '/api/reminders'], ['PUT', '/api/reminders/synthetic'],
 ['POST', '/api/automations'], ['PUT', '/api/automations/synthetic'],
 ['PUT', '/api/automation-drafts/synthetic'], ['POST', '/api/automation-templates/synthetic/drafts'],
 ['POST', '/api/friend-add-rules/drafts'], ['PUT', '/api/friend-add-rules/synthetic/draft'],
 ['POST', '/api/line-notifications/customer-definitions'], ['PUT', '/api/ec-commerce/settings/ec.order.confirmed'],
] as const)('ボタン定義を保存する %s %s は偽のMIMEでも共通境界で検査する', async (method, path) => {
 for (const uri of [preview, 'https://worker.test/images/hq-media-published/synthetic.png']) {
  const app=authenticatedApp();let saved=false;app.use('/api/*',hqMediaMessageBoundary);
  app.on(method,path,c=>{saved=true;return c.json({success:true});});
  const response=await app.request(path,{method,headers:{'Content-Type':'application/octet-stream'},
    body:JSON.stringify({content:JSON.stringify({action:{type:'uri',uri}})})});
  expect(response.status).toBe(uri===preview?422:200);expect(saved).toBe(uri!==preview);
  if(uri===preview)expect(await response.json()).toMatchObject({code:'HQ_MEDIA_PREVIEW_NOT_DELIVERABLE'});
 }
});
