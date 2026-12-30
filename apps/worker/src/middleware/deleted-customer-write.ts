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
 const contentType=c.req.header('content-type') ?? '';
 const body= /multipart\/form-data|application\/x-www-form-urlencoded/.test(contentType)
  ? Object.fromEntries(await c.req.raw.clone().formData().then(data=>Array.from(data.entries())).catch(()=>[]))
  : await c.req.raw.clone().json().catch(()=>null);
 if(path.some(isDeletedCustomerId) || containsInternalFriend(body) || containsInternalFriend(c.req.query()))return c.json({success:false,error:'友だちが見つかりません'},404);
 await next();
};
