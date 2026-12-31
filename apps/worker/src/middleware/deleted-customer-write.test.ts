import { Hono } from 'hono';
import { expect, it, vi } from 'vitest';
import { deletedCustomerWriteBoundary } from './deleted-customer-write.js';
import type { Env } from '../worker-env.js';
it('内部顧客を指定する個別操作を入口で拒否する',async()=>{
 const app=new Hono<Env>();let writes=0;
 app.use('*',deletedCustomerWriteBoundary);app.all('*',c=>{writes++;return c.json({ok:true});});
 for(const field of ['friendId','friend_id','friendIds','recipientId']){
  const response=await app.request('/api/action',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({[field]:field==='friendIds'?['deleted-customer:a']:'deleted-customer:a'})});
  expect(response.status).toBe(404);
 }
 for(const method of ['PUT','PATCH','POST','DELETE'])expect((await app.request('/api/friends/deleted-customer%3Aa/metadata',{method})).status).toBe(404);
 expect(writes).toBe(0);
 expect((await app.request('/api/action',{method:'POST',headers:{'content-type':'application/json'},body:'{"friendId":"ordinary"}'})).status).toBe(200);
 expect(writes).toBe(1);
});
it('content-typeのないJSONやフォーム指定も拒否する',async()=>{
 const app=new Hono<Env>();app.use('*',deletedCustomerWriteBoundary);app.post('*',c=>c.json({ok:true}));
 expect((await app.request('/api/action',{method:'POST',body:'{"targetFriendId":"deleted-customer:a"}'})).status).toBe(404);
 expect((await app.request('/api/action',{method:'POST',headers:{'content-type':'application/x-www-form-urlencoded'},body:'friendId=deleted-customer%3Aa'})).status).toBe(404);
});

it('大きなJSONは上限で拒否し画像と署名本文は共通入口で読まない',async()=>{
 const app=new Hono<Env>();app.use('*',deletedCustomerWriteBoundary);
 app.post('*',async c=>c.text(await c.req.text()));
 expect((await app.request('/api/action',{method:'POST',headers:{'content-type':'application/json','content-length':String(25*1024*1024)},body:'{}'})).status).toBe(413);
 for(const [path,type] of [['/api/integrations/stripe/webhook','application/json']]){
  const raw='  {"friendId":"deleted-customer:a","emoji":"😀"}  ';
  const response=await app.request(path,{method:'POST',headers:{'content-type':type},body:raw});
  expect(response.status).toBe(200);expect(await response.text()).toBe(raw);
 }
});

it('別名・重複項目・配列と前後の空白でも内部顧客を拒否する',async()=>{
 const app=new Hono<Env>();app.use('*',deletedCustomerWriteBoundary);app.post('*',c=>c.json({ok:true}));
 for(const body of [{friend:' deleted-customer:a'},{friends:[{id:'deleted-customer:a'}]},{ids:['deleted-customer:a']},{lineUserId:'deleted-customer:a'},{friendIds:{x:'deleted-customer:a'}},{targetId:'deleted-customer:a'},{subject_id:'deleted-customer:a'},{to:'deleted-customer:a'}]){
  expect((await app.request('/api/action',{method:'POST',headers:{'content-type':'Application/JSON'},body:JSON.stringify(body)})).status).toBe(404);
 }
 for(const body of ['friendId=ordinary&friendId=deleted-customer%3Aa','friendIds[]=deleted-customer%3Aa'])expect((await app.request('/api/action',{method:'POST',headers:{'content-type':'Application/X-WWW-Form-Urlencoded'},body})).status).toBe(404);
 expect((await app.request('/api/action?friendId=ordinary&friendId=deleted-customer:a',{method:'POST'})).status).toBe(404);
 expect((await app.request('/api/friends/deleted-customer%253Aa',{method:'POST'})).status).toBe(404);
 const deep='{"x":'.repeat(5000)+'{"friendId":"deleted-customer:a"}'+'}'.repeat(5000);
 expect((await app.request('/api/action',{method:'POST',headers:{'content-type':'application/json'},body:deep})).status).toBe(404);
});

it('multipartの重複指定を拒否し署名受信以外の連携APIにも境界を適用する',async()=>{
 const app=new Hono<Env>();app.use('*',deletedCustomerWriteBoundary);app.post('*',c=>c.json({ok:true}));
 const form=new FormData();form.append('friendId','ordinary');form.append('friendId','deleted-customer:a');
 expect((await app.request('/api/action',{method:'POST',body:form})).status).toBe(404);
 expect((await app.request('/api/integrations/settings',{method:'POST',headers:{'content-type':'application/json'},body:'{"friendId":"deleted-customer:a"}'})).status).toBe(404);
});

it('画像と署名受信の本文を共通入口で複製しない',async()=>{
 const app=new Hono<Env>();app.use('*',deletedCustomerWriteBoundary);app.post('*',async c=>c.text(await c.req.text()));
 const clone=vi.spyOn(Request.prototype,'clone');
 try{
  for(const [path,type] of [['/api/integrations/stripe/webhook','application/json'],['/api/integrations/eccube/events','application/json'],['/api/integrations/eccube/columns', 'application/json'],['/api/integrations/eccube/coupon-usages', 'application/json'],['/api/integrations/slack/events', 'application/json'],['/api/integrations/slack/actions', 'application/json'],['/api/integrations/codex-slack/events', 'application/json'],['/api/integrations/ai-loop/reports', 'application/json'],['/api/integrations/ig-harness/engagement', 'application/json'],['/api/ec/events', 'application/json'],['/api/shopping/webhooks', 'application/json'],['/api/booking/stripe-test/webhook', 'application/json'],['/api/booking/pass-payments/webhook', 'application/json'],['/api/liff/booking/setup-webhook', 'application/json'],['/api/hq/billing/webhook', 'application/json'],['/api/instagram/webhook', 'application/json'],['/api/meet-callback', 'application/json'],['/api/internal/deployments/events', 'application/json'],['/api/conversions/ingest/example','application/json'],['/api/webhooks/incoming/example/receive','application/json'],['/api/booking/payments/webhook/stripe','application/json'],['/api/restaurant-test/delivery/webhooks/example','application/json']]){
   const body=' {"emoji":"😀"} ';
   const response=await app.request(path,{method:'POST',headers:{'content-type':type,'content-length':String(100*1024*1024)},body});
   expect(response.status).toBe(200);expect(await response.text()).toBe(body);
  }
  expect(clone).not.toHaveBeenCalled();
 }finally{clone.mockRestore();}
});

it('3枚分の画像本文を下流へ渡しRequestを複製しない',async()=>{
 const app=new Hono<Env>();app.use('*',deletedCustomerWriteBoundary);
 app.post('*',async c=>c.json({length:(await c.req.json()).image.length}));
 const clone=vi.spyOn(Request.prototype,'clone');
 try {
  const image='A'.repeat(20*1024*1024);
  const response=await app.request('/api/action',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({image})});
  expect(response.status).toBe(200);expect(await response.json()).toEqual({length:image.length});
  expect(clone).not.toHaveBeenCalled();
 }finally{clone.mockRestore();}
});

it('本文のない操作は本文のないまま下流へ渡す',async()=>{
 const app=new Hono<Env>();app.use('*',deletedCustomerWriteBoundary);
 app.post('*',c=>c.json({empty:c.req.raw.body===null}));
 expect(await (await app.request('/api/action',{method:'POST',headers:{'content-type':'application/json'}})).json()).toEqual({empty:true});
});

it('種類の見出しがない本文をバイトのまま渡す',async()=>{
 const app=new Hono<Env>();app.use('*',deletedCustomerWriteBoundary);app.post('*',async c=>new Response(await c.req.arrayBuffer()));
 const bytes=new Uint8Array([137,80,78,71,255,0,239,187,191]);
 const response=await app.request('/api/images',{method:'POST',body:bytes});
 expect(response.status).toBe(200);expect(new Uint8Array(await response.arrayBuffer())).toEqual(bytes);
});

it('見出しのないJSONバイトでも内部顧客への操作を拒否する',async()=>{
 const app=new Hono<Env>();let writes=0;app.use('*',deletedCustomerWriteBoundary);app.post('*',c=>{writes++;return c.json({ok:true})});
 const response=await app.request('/api/action',{method:'POST',body:new TextEncoder().encode('{"friendId":"deleted-customer:a"}')});
 expect(response.status).toBe(404);expect(writes).toBe(0);
});

it('ショッピングの署名付きの知らせは、購入者が書いた文字や先頭の印に関わらず、バイトのまま受け口へ渡す',async()=>{
 const app=new Hono<Env>();app.use('*',deletedCustomerWriteBoundary);
 app.post('/api/shopping/webhooks',async c=>new Response(await c.req.arrayBuffer()));
 const bytes=new Uint8Array([239,187,191,...new TextEncoder().encode('{"note_attributes":[{"to":"deleted-customer:x"}]}')]);
 const response=await app.request('/api/shopping/webhooks',{method:'POST',headers:{'content-type':'application/json'},body:bytes});
 expect(response.status).toBe(200);expect(new Uint8Array(await response.arrayBuffer())).toEqual(bytes);
});

it.each(['application/octet-stream','application/json; charset=utf-8','APPLICATION/JSON',undefined])('本文の種類 %s でも同じ顧客検査と下流のJSON読取を使う',async(contentType)=>{
 const app=new Hono<Env>();let writes=0;
 app.use('*',deletedCustomerWriteBoundary);
 app.post('*',async c=>{const body=await c.req.json();writes++;return c.json(body)});
 const headers=contentType?{'content-type':contentType}:undefined;
 const request=(friendId:string)=>app.request('/api/action',{method:'POST',headers,body:new TextEncoder().encode(JSON.stringify({friendId}))});
 expect((await request('deleted-customer:a')).status).toBe(404);
 expect(writes).toBe(0);
 expect(await (await request('ordinary')).json()).toEqual({friendId:'ordinary'});
 expect(writes).toBe(1);
});
it('バイナリ本文のバイトを変えず下流へ渡す',async()=>{
 const app=new Hono<Env>();app.use('*',deletedCustomerWriteBoundary);
 app.post('*',async c=>new Response(await c.req.arrayBuffer()));
 const bytes=new Uint8Array([137,80,78,71,255,0,239,187,191]);
 const response=await app.request('/api/images',{method:'POST',headers:{'content-type':'image/png'},body:bytes});
 expect(new Uint8Array(await response.arrayBuffer())).toEqual(bytes);
});
it.each([
 ['/api/broadcast-message-assets/upload','video/mp4'],['/api/images','image/png'],['/api/rich-menus/a/image','image/jpeg'],['/api/chats/a/attachments/upload','application/pdf'],
 ['/api/chats/a/attachments/upload','application/zip'],
 ['/api/chats/a/attachments/upload','application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
 ['/api/chats/a/attachments/upload','application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'],
 ['/api/chats/a/attachments/upload','application/vnd.openxmlformats-officedocument.presentationml.presentation'],
 ['/api/forms/a/files','image/jpeg'],['/api/forms/a/files','application/pdf'],
 ['/api/rich-menu-groups/a/pages/b/image','image/png'],['/api/friends/a/salon-chart-photos','image/webp'],['/api/hq/templates/media','image/png'],
])('ファイルをそのまま受ける口 %s は、共通入口で読み込まずに流す',async(path,type)=>{
 const app=new Hono<Env>();app.use('*',deletedCustomerWriteBoundary);
 let received:ReadableStream|null=null;
 app.post('*',c=>{received=c.req.raw.body;return c.json({ok:true});});
 const request=new Request(`http://localhost${path}`,{method:'POST',headers:{'content-type':type,'content-length':String(150*1024*1024)},body:new Uint8Array([0,0,0,24])});
 const original=request.body;
 expect((await app.request(request)).status).toBe(200);
 expect(received).toBe(original);
});
it.each([
 ['/api/images','application/json'],['/api/images','application/octet-stream'],['/api/images','image/png; a=application/json'],['/api/action','image/png'],['/api/broadcast-message-assets/upload-sessions','video/mp4'],
 ['/api/forms/a/files','application/json'],['/api/forms/a/submit','image/png'],['/api/friends/a/salon-chart-photos/b','image/png'],['/api/chats/a/attachments/upload','application/octet-stream'],['/api/action','application/zip'],
])('%s へ %s で送ったJSONは検査を通る',async(path,type)=>{
 const app=new Hono<Env>();app.use('*',deletedCustomerWriteBoundary);app.post('*',c=>c.json({ok:true}));
 expect((await app.request(path,{method:'POST',headers:{'content-type':type},body:'{"friendId":"deleted-customer:a"}'})).status).toBe(404);
});
it('内部顧客のカルテ写真の口は、画像でも友だちなしとして断る',async()=>{
 const app=new Hono<Env>();app.use('*',deletedCustomerWriteBoundary);app.post('*',c=>c.json({ok:true}));
 expect((await app.request('/api/friends/deleted-customer:a/salon-chart-photos',{method:'POST',headers:{'content-type':'image/png'},body:new Uint8Array([137,80,78,71])})).status).toBe(404);
});
it('同じ道でも送信以外の操作は、画像と名乗っても検査を通る',async()=>{
 const app=new Hono<Env>();app.use('*',deletedCustomerWriteBoundary);app.delete('*',c=>c.json({ok:true}));
 expect((await app.request('/api/hq/templates/media',{method:'DELETE',headers:{'content-type':'image/png'},body:'{"friendId":"deleted-customer:a"}'})).status).toBe(404);
});
