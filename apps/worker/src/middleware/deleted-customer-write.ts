import type { MiddlewareHandler } from 'hono';
import { isDeletedCustomerId } from '@line-crm/db';
import type { Env } from '../worker-env.js';
function containsInternalFriend(value: unknown, field=''): boolean {
 if(typeof value==='string') return /(friend_?ids?|recipient_?ids?)$/i.test(field) && isDeletedCustomerId(value);
 if(Array.isArray(value))return value.some(item=>containsInternalFriend(item,field));
 return !!value && typeof value==='object' && Object.entries(value).some(([key,item])=>containsInternalFriend(item,key));
}
/** 内部の金融記録は、個別APIや公開APIからも顧客として操作させない。 */
export const deletedCustomerWriteBoundary: MiddlewareHandler<Env> = async(c,next)=>{
 if(['GET','HEAD','OPTIONS'].includes(c.req.method))return next();
 const path=c.req.path.split('/').map(part=>{try{return decodeURIComponent(part);}catch{return part;}});
 // 外部署名の本文は各受け口の上限と検証に任せ、共通入口では消費しない。
 if(c.req.path.startsWith('/api/integrations/'))return next();
 const contentType=(c.req.header('content-type') ?? '').toLowerCase();
 const form=/application\/x-www-form-urlencoded/.test(contentType);
 const json=!contentType || /application\/(?:[a-z0-9.+-]+\+)?json|text\/plain/.test(contentType);
 let body:unknown=null;
 if(form || json){
  const limit=10*1024*1024;
  if(Number(c.req.header('content-length'))>limit)return c.json({success:false,error:'本文が大きすぎます'},413);
  const reader=c.req.raw.clone().body?.getReader();
  const chunks:Uint8Array[]=[];let size=0;
  if(reader)while(true){
   const part=await reader.read();if(part.done)break;
   size+=part.value.byteLength;
   if(size>limit){void reader.cancel();return c.json({success:false,error:'本文が大きすぎます'},413);}
   chunks.push(part.value);
  }
  const bytes=new Uint8Array(size);let offset=0;
  for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.byteLength;}
  const text=new TextDecoder().decode(bytes);
  if(form)body=Object.fromEntries(new URLSearchParams(text));
  else try{body=JSON.parse(text);}catch{body=null;}
 }
 if(path.some(isDeletedCustomerId) || containsInternalFriend(body) || containsInternalFriend(c.req.query()))return c.json({success:false,error:'友だちが見つかりません'},404);
 await next();
};
