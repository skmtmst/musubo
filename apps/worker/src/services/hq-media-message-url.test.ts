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
 it.each(['/api/broadcasts','/api/scenarios/x/steps','/api/reminders','/api/templates','/api/hq/templates/x/distribute'])('未知を含む保存入口 %s を422で閉じる',async path=>{
   const app=new Hono<Env>();let saved=false;app.use('*',hqMediaMessageBoundary);app.post('*',c=>{saved=true;return c.json({success:true});});
   const response=await app.request(path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({messageContent:JSON.stringify({originalContentUrl:preview})})});
   expect(response.status).toBe(422);expect(saved).toBe(false);
 });
});

 it('Content-Type がJSONでなくても見本URLの保存を拒否する',async()=>{
   const app=new Hono<Env>();app.use('*',hqMediaMessageBoundary);app.post('*',c=>c.json({success:true}));
   expect((await app.request('/api/templates',{method:'POST',headers:{'Content-Type':'text/plain'},body:JSON.stringify({messageContent:preview})})).status).toBe(422);
 });
