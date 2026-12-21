import {afterAll,beforeAll,expect,it,vi} from 'vitest';
import {createTestD1} from '../test-utils/d1-sqlite.js';
import {withShopMediaOutbound,shopMediaBindings} from './shop-media-outbound.js';
import {getPinnedMediaObject} from './media-upload-storage.js';
import type {WorkerBindings} from '../worker-bindings.js';
const original=globalThis.fetch,transport=vi.fn(async()=>new Response('{}'));
beforeAll(()=>{globalThis.fetch=transport as typeof fetch;});afterAll(()=>{globalThis.fetch=original;});
const key='media/a/final/test.png';
function setup(){const t=createTestD1();t.raw.exec(`INSERT INTO shop_media_publication_history VALUES('v','m','${key}','unpublished','2030-01-01')`);return t;}
it.each(['text','form','query','request','urlencoded'])('外向き%s送信の直前に公開を記録する',async kind=>{
 const t=setup(),env={DB:t.db} as WorkerBindings;
 try{await withShopMediaOutbound(env,async()=>{
  const url='https://out.example.test/post',value=`画像（https://images.test/social-media/images/${key}）`;
  if(kind==='query')await fetch(`${url}?image_url=${encodeURIComponent(value)}`);
  else if(kind==='request')await fetch(new Request(url,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({image:value})}));
  else if(kind==='form'){const body=new FormData();body.set('image',value);await fetch(url,{method:'POST',body});}
  else if(kind==='urlencoded')await fetch(url,{method:'POST',body:new URLSearchParams({image:value})});
  else await fetch(url,{method:'POST',body:JSON.stringify({image:value})});
 });expect(t.raw.prepare("SELECT state FROM shop_media_publication_history WHERE version_id='v'").get()).toEqual({state:'published'});
 }finally{t.raw.close();}
});
it('削除中・削除済み・DB失敗では外へ送らない',async()=>{
 const t=setup(),env={DB:t.db} as WorkerBindings;
 try{
  t.raw.prepare('INSERT INTO shop_media_deleted_tokens VALUES(?)').run(key);
  const calls=transport.mock.calls.length;
  await expect(withShopMediaOutbound(env,()=>fetch('https://out.test',{method:'POST',body:JSON.stringify({image:key})}))).rejects.toThrow('SHOP_MEDIA_DELETED_REFERENCE');
  expect(transport.mock.calls.length).toBe(calls);
  t.raw.exec('DELETE FROM shop_media_deleted_tokens; DROP TABLE shop_media_reference_tokens');
  await expect(withShopMediaOutbound(env,()=>fetch('https://out.test',{method:'POST',body:JSON.stringify({image:key})}))).rejects.toThrow();
  expect(transport.mock.calls.length).toBe(calls);
 }finally{t.raw.close();}
});
it('内部の検査は公開せず、配る読み取りだけ公開する',async()=>{
 const t=setup(),bucket={get:vi.fn(async()=>({body:new ReadableStream()}))} as unknown as R2Bucket;
 try{await getPinnedMediaObject(bucket,key,undefined,{kind:'internal'});
  expect(t.raw.prepare('SELECT state FROM shop_media_publication_history').get()).toEqual({state:'unpublished'});
  await getPinnedMediaObject(bucket,key,undefined,{kind:'deliver',db:t.db});
  expect(t.raw.prepare('SELECT state FROM shop_media_publication_history').get()).toEqual({state:'published'});
 }finally{t.raw.close();}
});
it('waitUntil相当の続きと並行する店で非同期コンテキストを混ぜない',async()=>{
 const a=setup(),b=setup();try{
  a.raw.prepare('INSERT INTO shop_media_deleted_tokens VALUES(?)').run(key);
  const [one,two]=await Promise.allSettled([withShopMediaOutbound({DB:a.db} as WorkerBindings,async()=>{await Promise.resolve();return fetch('https://out.test',{method:'POST',body:key});}),withShopMediaOutbound({DB:b.db} as WorkerBindings,async()=>{await Promise.resolve();return fetch('https://out.test',{method:'POST',body:key});})]);
  expect(one.status).toBe('rejected');expect(two.status).toBe('fulfilled');
 }finally{a.raw.close();b.raw.close();}
});
it('コンテキスト欠落と判定不能のストリームは送らない',async()=>{
 const calls=transport.mock.calls.length;
 await expect(fetch('https://out.test',{method:'POST',body:key})).rejects.toThrow('CONTEXT_REQUIRED');
 await expect(fetch('https://out.test',{method:'POST',body:new ReadableStream()})).rejects.toThrow('STREAM_UNVERIFIED');
 expect(transport.mock.calls.length).toBe(calls);
});
it('EMAIL bindingは読める本文だけ公開確認して送り、不透明なmessageは拒否する',async()=>{
 const t=setup(),send=vi.fn(async()=>({messageId:'mail'}));try{
  const env=shopMediaBindings({DB:t.db,EMAIL:{send}} as unknown as WorkerBindings);
  await env.EMAIL!.send({from:'a@test',to:'b@test',subject:'画像',text:key});
  expect(send).toHaveBeenCalledTimes(1);
  expect(t.raw.prepare('SELECT state FROM shop_media_publication_history').get()).toEqual({state:'published'});
  await expect(env.EMAIL!.send({from:'a@test',to:'b@test'} as EmailMessage)).rejects.toThrow('BODY_UNVERIFIED');
 }finally{t.raw.close();}
});
it('削除済みIDを含むSlackの障害報告は止めず、顧客向け送信は止める',async()=>{
 const t=setup();try{
  t.raw.prepare('INSERT INTO shop_media_deleted_tokens VALUES(?)').run(key);
  await withShopMediaOutbound({DB:t.db} as WorkerBindings,()=>fetch('https://slack.com/api/chat.postMessage',{method:'POST',body:JSON.stringify({text:key})}));
  await expect(withShopMediaOutbound({DB:t.db} as WorkerBindings,()=>fetch('https://slack.com.evil.test/api/chat.postMessage',{method:'POST',body:key}))).rejects.toThrow();
 }finally{t.raw.close();}
});

it('requestId等のUUIDだけの外部通信はD1へ触れない',async()=>{
 const batch=vi.fn(),DB={batch,prepare:vi.fn()};
 await withShopMediaOutbound({DB} as unknown as WorkerBindings,()=>fetch('https://out.test',{method:'POST',body:JSON.stringify({requestId:'12345678-1234-1234-1234-123456789012'})}));
 expect(batch).not.toHaveBeenCalled();expect(DB.prepare).not.toHaveBeenCalled();
});
