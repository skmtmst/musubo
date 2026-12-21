import type {MiddlewareHandler} from 'hono';
import {registerD1BindingIdentity} from '../lib/d1-timing.js';
import type {Env} from '../worker-env.js';
export function isShopMediaConflict(error:unknown):boolean{
 for(let e=error,depth=0;e&&depth<6;depth++,e=(e as {cause?:unknown}).cause){if(/SHOP_MEDIA_(DELETING|CONFLICT|DELETED_REFERENCE)/.test(String(e)))return true;}
 return false;
}
/** ローカルcatchがDB例外を包んでも、同じ要求の保存失敗を成功に変えない。 */
export function observeShopConflicts(native:D1Database,onConflict:(error:unknown)=>void):D1Database{
 const unwrap=new WeakMap<object,D1PreparedStatement>();
 const call=async(target:object,key:PropertyKey,args:unknown[])=>{try{return await Reflect.apply(Reflect.get(target,key),target,args);}catch(error){if(isShopMediaConflict(error))onConflict(error);throw error;}};
 const statement=(s:D1PreparedStatement):D1PreparedStatement=>{
  const proxy=new Proxy(s,{get(target,key){if(key==='bind')return(...args:unknown[])=>statement(target.bind(...args));if(['run','all','first','raw'].includes(String(key)))return(...args:unknown[])=>call(target,key,args);return Reflect.get(target,key);}});
  unwrap.set(proxy,s);return proxy;
 };
 const wrapped=new Proxy(native,{get(target,key){
  if(key==='prepare')return(sql:string)=>statement(target.prepare(sql));
  if(key==='batch')return(values:D1PreparedStatement[])=>call(target,key,[values.map(v=>unwrap.get(v)??v)]);
  if(key==='exec')return(sql:string)=>call(target,key,[sql]);
  if(key==='withSession')return(...args:unknown[])=>observeShopConflicts(Reflect.apply(Reflect.get(target,key),target,args),onConflict);
  const value=Reflect.get(target,key);return typeof value==='function'?value.bind(target):value;
 }});
 registerD1BindingIdentity(wrapped,native);
 return wrapped;
}
export const shopMediaConflictBoundary:MiddlewareHandler<Env>=async(c,next)=>{
 if(!c.env?.DB)return next();
 let conflict:unknown;
 c.env={...c.env,DB:observeShopConflicts(c.env.DB,error=>{conflict=error;})};
 try{await next();}catch(error){if(!isShopMediaConflict(error))throw error;conflict=error;}
 if(conflict)c.res=c.json(shopMediaConflictPayload(conflict),409);
};

export function shopMediaConflictPayload(error:unknown){
 for(let e=error,depth=0;e&&depth<6;depth++,e=(e as {cause?:unknown}).cause){
  if(String(e).includes('SHOP_MEDIA_DELETED_REFERENCE'))return {success:false as const,code:'SHOP_MEDIA_DELETED_REFERENCE',error:'削除済みのファイルが含まれているため送信・表示できません。登録メディアからファイルを選び直してください。'};
 }
 return {success:false as const,code:'SHOP_MEDIA_DELETING',error:'このファイルは完全削除の処理中です。別のファイルを選び、読み直してから保存してください。'};
}
