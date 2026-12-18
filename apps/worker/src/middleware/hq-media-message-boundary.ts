import type { MiddlewareHandler } from 'hono';
import type { Env } from '../worker-env.js';
import { hqMediaPreviewUrls } from '../services/hq-media-message-url.js';

/** 未知の保存入口も閉じる。公開へ変換する2入口は各サービスのatomic batchに任せる。 */
export const hqMediaMessageBoundary:MiddlewareHandler<Env>=async(c,next)=>{
  if(['GET','HEAD','OPTIONS'].includes(c.req.method))return next();
  let body:unknown;try{body=await c.req.raw.clone().json();}catch{return next();}
  if(!hqMediaPreviewUrls(body).length)return next();
  const publicationSave=c.req.method==='POST'&&/^\/api\/hq\/(broadcasts|templates)$/.test(c.req.path)||c.req.method==='PATCH'&&/^\/api\/hq\/(broadcasts|templates)\/[^/]+$/.test(c.req.path);
  if(publicationSave)return next();
  return c.json({success:false,code:'HQ_MEDIA_PREVIEW_NOT_DELIVERABLE',error:'統括メディアの見本URLは配信できません。統括で公開した画像を選んでください'},422);
};
