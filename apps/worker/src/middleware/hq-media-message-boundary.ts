import type { MiddlewareHandler } from 'hono';
import type { Env } from '../worker-env.js';
import { readBoundedText } from '../lib/input-errors.js';
import { hqMediaPreviewUrls } from '../services/hq-media-message-url.js';
import { matchesLineMessageSaveRoute } from './line-message-save-routes.js';

export const LINE_MESSAGE_BOUNDARY_MAX_BYTES=1024*1024;
/** LINE本文の保存入口だけを、全文のclone/JSON解析より先に上限付きで読む。 */
export const hqMediaMessageBoundary:MiddlewareHandler<Env>=async(c,next)=>{
  if(!matchesLineMessageSaveRoute(c.req.method,c.req.path)||c.req.raw.body===null)return next();
  const text=await readBoundedText(c.req.raw,LINE_MESSAGE_BOUNDARY_MAX_BYTES);
  if(text===null)return c.json({success:false,error:'送信内容が大きすぎます'},413);
  c.req.raw=new Request(c.req.raw,{body:text});
  let body:unknown;try{body=JSON.parse(text);}catch{return next();}
  if(!hqMediaPreviewUrls(body).length)return next();
  const publicationSave=c.req.method==='POST'&&/^\/api\/hq\/(broadcasts|templates)$/.test(c.req.path)||c.req.method==='PATCH'&&/^\/api\/hq\/(broadcasts|templates)\/[^/]+$/.test(c.req.path);
  if(publicationSave)return next();
  return c.json({success:false,code:'HQ_MEDIA_PREVIEW_NOT_DELIVERABLE',error:'統括メディアの見本URLは配信できません。統括で公開した画像を選んでください'},422);
};
