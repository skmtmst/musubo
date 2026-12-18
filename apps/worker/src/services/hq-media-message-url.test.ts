import { describe, expect, it } from 'vitest';
import { Hono } from 'hono';
import type { Env } from '../worker-env.js';
import { hqMediaMessageBoundary } from '../middleware/hq-media-message-boundary.js';
import { parseBroadcastMessageParts } from '../features/broadcasts/broadcast-message-set.js';
import { buildMessage } from './line-message.js';
import { assertNoHqMediaPreview, hqMediaPreviewUrls, replaceHqMediaPreviewUrls } from './hq-media-message-url.js';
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
   const app=new Hono<Env>();let saved=false;app.use('*',hqMediaMessageBoundary);app.post('*',c=>{saved=true;return c.json({success:true});});
   const response=await app.request(path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({messageContent:JSON.stringify({originalContentUrl:preview})})});
   expect(response.status).toBe(422);expect(saved).toBe(false);
 });
});

 it('Content-Type がJSONでなくても見本URLの保存を拒否する',async()=>{
   const app=new Hono<Env>();app.use('*',hqMediaMessageBoundary);app.post('*',c=>c.json({success:true}));
   expect((await app.request('/api/templates',{method:'POST',headers:{'Content-Type':'text/plain'},body:JSON.stringify({messageContent:preview})})).status).toBe(422);
 });

it('S2: 管理画面のエラー報告・問い合わせ・チャットは見本URLが本文にあっても妨げない',async()=>{
 const {clientErrors}=await import('../routes/client-errors.js');
 const app=new Hono<Env>();app.use('*',async(c,next)=>{c.set('staff',{id:'synthetic',role:'admin',name:'synthetic',tenantId:'synthetic',readOnly:false});await next();});app.use('*',hqMediaMessageBoundary);app.route('/',clientErrors);
 app.post('/api/hq/support',c=>c.json({success:true},201));app.post('/api/chats/messages',c=>c.json({success:true},201));
 for(const path of ['/api/client-errors','/api/hq/support','/api/chats/messages']){
   const response=await app.request(path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({message:`読めません: ${preview}`})},{} as Env['Bindings']);
   expect(response.status).toBeGreaterThanOrEqual(200);expect(response.status).toBeLessThan(300);
 }
});
it('S2: 1MBを超える本文はJSON解析前に413で止め、宣言済みの巨大ストリームを読まない',async()=>{
 const app=new Hono<Env>();app.use('*',hqMediaMessageBoundary);app.post('*',c=>c.json({success:true}));
 let reads=0;const body=new ReadableStream<Uint8Array>({pull(controller){reads++;controller.enqueue(new TextEncoder().encode('{}'));controller.close();}},{highWaterMark:0});
 const request=new Request('https://worker.test/api/templates',{method:'POST',headers:{'Content-Type':'application/json','Content-Length':String(1024*1024+1)},body,duplex:'half'} as RequestInit);
 const response=await app.request(request);expect(response.status).toBe(413);expect(reads).toBe(0);
});

it('S2: 長さの宣言が無いストリームも超過したチャンクで止め、続きを読まない',async()=>{
 const app=new Hono<Env>();app.use('*',hqMediaMessageBoundary);app.post('*',c=>c.json({success:true}));
 let reads=0;const body=new ReadableStream<Uint8Array>({pull(controller){reads++;controller.enqueue(new Uint8Array(1024*1024+1));}},{highWaterMark:0});
 const response=await app.request(new Request('https://worker.test/api/templates',{method:'POST',body,duplex:'half'} as RequestInit));
 expect(response.status).toBe(413);expect(reads).toBe(1);
});

it('本文なしの送信操作はJSON本文を作らず、後続の認可・送信へ渡す',async()=>{
 const {inputJsonBoundary}=await import('../lib/input-errors.js');
 const app=new Hono<Env>();app.use('*',hqMediaMessageBoundary);app.post('/api/broadcasts/:id/send',inputJsonBoundary(),c=>c.json({bodyAbsent:c.req.raw.body===null}));
 const response=await app.request('/api/broadcasts/id/send',{method:'POST',headers:{'Content-Type':'application/json'}});
 expect(response.status).toBe(200);expect(await response.json()).toEqual({bodyAbsent:true});
});
