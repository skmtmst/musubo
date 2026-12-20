import {isRegisteredDeliveryStream} from './shop-media-streams.js';
import {AsyncLocalStorage} from 'node:async_hooks';
import type {WorkerBindings} from '../worker-bindings.js';
import {publishShopMediaTokens,shopPublicationTokens} from './shop-media-publication-tokens.js';
const storage=new AsyncLocalStorage<WorkerBindings>();
let installed=false;
async function inspectBody(input:RequestInfo|URL,init?:RequestInit):Promise<unknown[]>{
 const values:unknown[]=[input instanceof Request?input.url:String(input)];
 const body=init?.body,headers=new Headers(init?.headers??(input instanceof Request?input.headers:undefined));
 const text=/json|text|urlencoded/i.test(headers.get('content-type')??'');
 if(typeof body==='string')values.push(body);
 else if(body instanceof URLSearchParams)values.push(body.toString());
 else if(body instanceof FormData){for(const [,v] of body)if(typeof v==='string')values.push(v);}
 else if(body instanceof ReadableStream){if(!isRegisteredDeliveryStream(body))throw new Error('SHOP_MEDIA_OUTBOUND_STREAM_UNVERIFIED');}
 else if(body!=null&&text)values.push(await new Response(body).text());
 else if(body==null&&input instanceof Request&&input.body){
  if(!text)throw new Error('SHOP_MEDIA_OUTBOUND_STREAM_UNVERIFIED');
  values.push(await input.clone().text());
 }
 return values;
}
/** 全HTTP出口。バイナリの原本はdeliver指定のR2読み取り時に記録済み。 */
function install(){
 if(installed)return;installed=true;
 const original=globalThis.fetch;
 globalThis.fetch=(async(input:RequestInfo|URL,init?:RequestInit)=>{
  const destination=new URL(input instanceof Request?input.url:String(input));
  // 運営の障害報告はメディアの公開・配信ではない。削除済みIDの診断も届ける。
  if(destination.origin==='https://slack.com' && destination.pathname.startsWith('/api/'))return original(input,init);
  const values=await inspectBody(input,init),tokens=shopPublicationTokens(values);
  if(tokens.some(x=>x.startsWith('media/')) || values.some(value=>typeof value==='string' && /["'](?:mediaId|media_id|mediaVersionId|media_version_id)["']\s*:/.test(value))){
   const env=storage.getStore();if(!env)throw new Error('SHOP_MEDIA_OUTBOUND_CONTEXT_REQUIRED');
   await publishShopMediaTokens(env.DB,values);
  }
  return original(input,init);
 }) as typeof fetch;
}
export function withShopMediaOutbound<T>(env:WorkerBindings,work:()=>T):T{
 install();return storage.run(env,work);
}
/** EMAILはfetchを通らない。読めないopaqueなメールは送り手の明示対応が必要。 */
export function shopMediaBindings(env:WorkerBindings):WorkerBindings{
 if(!env?.EMAIL)return env;
 return {...env,EMAIL:new Proxy(env.EMAIL,{get(target,key){
  if(key==='send')return async(message:Parameters<SendEmail['send']>[0])=>{
   if(!('subject' in message))throw new Error('SHOP_MEDIA_EMAIL_BODY_UNVERIFIED');
   await publishShopMediaTokens(env.DB,message);return target.send(message);
  };
  const value=Reflect.get(target,key);return typeof value==='function'?value.bind(target):value;
 }})};
}
