import type { MiddlewareHandler } from 'hono';
import { isDeletedCustomerId } from '@line-crm/db';
import { CHAT_FILE_TYPES } from '@line-crm/shared';
import type { Env } from '../worker-env.js';
const FRIEND_FIELDS = new Set(['friend','friends','friendid','friendids','recipient','recipients','recipientid','recipientids','id','ids','targetid','targetids','subjectid','subjectids','to','lineuserid','lineuserids','lineuid','targetfriendid','targetfriendids','sourcefriendid']);
const SIGNED_BODY_PATHS = new Set([
 '/api/integrations/stripe/webhook',
 '/api/integrations/eccube/events',
 '/api/integrations/eccube/columns',
 '/api/integrations/eccube/coupon-usages',
 '/api/integrations/slack/events',
 '/api/integrations/slack/actions',
 '/api/integrations/codex-slack/events',
 '/api/integrations/ai-loop/reports',
 '/api/integrations/ig-harness/engagement',
 '/api/ec/events',
 '/api/shopping/webhooks',
 '/api/booking/stripe-test/webhook',
 '/api/booking/pass-payments/webhook',
 '/api/liff/booking/setup-webhook',
 '/api/hq/billing/webhook',
 '/api/instagram/webhook',
 '/api/meet-callback',
 '/api/internal/deployments/events',
]);
// ファイルをそのまま受ける口。下の種類の時は本文をJSONとして読まず、大きさは各受け口が読みながら止める。
const RAW_UPLOAD_PATH=/^\/api\/(?:broadcast-message-assets\/upload|images|rich-menus\/[^/]+\/image|rich-menu-groups\/[^/]+\/pages\/[^/]+\/image|chats\/[^/]+\/attachments\/upload|forms\/[^/]+\/files|friends\/[^/]+\/salon-chart-photos|hq\/templates\/media)$/;
const isRawFileType=(contentType:string) => {
 const type=contentType.split(';',1)[0].trim();
 return !contentType.includes('json') && (/^(?:image|video|audio)\/[a-z0-9.+-]+$/.test(type) || Object.hasOwn(CHAT_FILE_TYPES,type));
};
// 5MiBの画像3枚をbase64化した本文と付随項目を受け入れる。
const BODY_LIMIT=24*1024*1024;
const normalizeField = (field:string) => field.toLowerCase().replace(/[_\[\]-]/g,'');
function containsInternalFriend(value: unknown, field=''): boolean {
 const pending:Array<{value:unknown;field:string}>=[{value,field}];
 while(pending.length){
  const current=pending.pop()!;
  const key=normalizeField(current.field);
  if(typeof current.value==='string'){
   if(FRIEND_FIELDS.has(key) && isDeletedCustomerId(current.value.trim()))return true;
  }else if(Array.isArray(current.value)){
   for(const item of current.value)pending.push({value:item,field:key});
  }else if(current.value && typeof current.value==='object'){
   for(const [name,item] of Object.entries(current.value))pending.push({value:item,field:FRIEND_FIELDS.has(key)?key:name});
  }
 }
 return false;
}
/** 内部の金融記録は、個別APIや公開APIからも顧客として操作させない。 */
export const deletedCustomerWriteBoundary: MiddlewareHandler<Env> = async(c,next)=>{
 if(['GET','HEAD','OPTIONS'].includes(c.req.method))return next();
 const path=c.req.path.split('/').map(part=>{
  for(let depth=0;depth<10;depth++){
   try{const decoded=decodeURIComponent(part);if(decoded===part)break;part=decoded;}catch{break;}
  }
  return part.trim();
 });
 if(path.some(isDeletedCustomerId) || Array.from(new URL(c.req.url).searchParams).some(([key,value])=>containsInternalFriend(value,key)))return c.json({success:false,error:'友だちが見つかりません'},404);
 // 外部署名の本文は各受け口の上限と検証に任せ、共通入口では消費しない。
 if(SIGNED_BODY_PATHS.has(c.req.path) || /^\/api\/(?:conversions\/ingest\/[^/]+|webhooks\/incoming\/[^/]+\/receive|booking\/payments\/webhook\/[^/]+|restaurant-test\/delivery\/webhooks\/[^/]+)$/.test(c.req.path))return next();
 if(c.req.raw.body===null)return next();
 const contentType=(c.req.header('content-type') ?? '').trim().toLowerCase();
 if(c.req.method==='POST' && RAW_UPLOAD_PATH.test(c.req.path) && isRawFileType(contentType))return next();
 const multipart=/multipart\/form-data/.test(contentType);
 const form=multipart || /application\/x-www-form-urlencoded/.test(contentType);
 let body:unknown=null;
 if(Number(c.req.header('content-length'))>BODY_LIMIT)return c.json({success:false,error:'本文が大きすぎます'},413);
 const reader=c.req.raw.body.getReader();
 const chunks:Uint8Array[]=[];let size=0;
 while(true){
  const part=await reader.read();if(part.done)break;
  size+=part.value.byteLength;
  if(size>BODY_LIMIT){void reader.cancel();return c.json({success:false,error:'本文が大きすぎます'},413);}
  chunks.push(part.value);
 }
 // 読み終えた元のストリームを置き換え、rawを読む既存の検証にも同じ本文を渡す。
 reader.releaseLock();
 const bytes=new Uint8Array(size);let offset=0;
 for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.byteLength;}
 chunks.length=0;
 c.req.raw=new Request(c.req.raw,{body:bytes});
 if(multipart){
  const data=await new Response(bytes,{headers:{'content-type':c.req.header('content-type')!}}).formData().catch(()=>null);
  body=data?Array.from(data,([key,value])=>({[key]:value})):null;
 }else{
  const text=new TextDecoder().decode(bytes);
  if(form)body=Array.from(new URLSearchParams(text),([key,value])=>({[key]:value}));
  else try{body=JSON.parse(text);}catch{body=null;}
 }
 if(containsInternalFriend(body))return c.json({success:false,error:'友だちが見つかりません'},404);
 body=null;
 await next();
};
