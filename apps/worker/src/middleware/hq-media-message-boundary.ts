import type { Context, MiddlewareHandler } from 'hono';
import type { Env } from '../worker-env.js';
import { readBoundedText } from '../lib/input-errors.js';
import { HQ_MEDIA_PREVIEW_NOT_DELIVERABLE_MESSAGE, hqMediaPreviewUrls } from '../services/hq-media-message-url.js';
import { matchesLineMessageSaveRoute } from './line-message-save-routes.js';

export const LINE_MESSAGE_BOUNDARY_MAX_BYTES=1024*1024;
/** 除外以外のAPI本文を、全文のclone/JSON解析より先に上限付きで読む。 */
export const hqMediaMessageBoundary:MiddlewareHandler<Env>=async(c,next)=>{
  if(!c.get('staff'))return next();
  if(!matchesLineMessageSaveRoute(c.req.method,c.req.path)||c.req.raw.body===null)return next();
  // JSONで定義を保存する口は、偽のContent-Typeでもc.req.json()が読む。
  // 画像のバイナリ入口は、各入口の読み取り方法と上限を維持する。
  const jsonDefinition = /^\/api\/(?:rich-menus|rich-menu-groups|templates|message-templates|auto-replies|broadcasts|scenarios|reminders|automations|automation-drafts|automation-templates|friend-add-rules|line-notifications|ec-commerce)(?:\/|$)/.test(c.req.path)
    && !/^\/api\/broadcasts\/[^/]+\/cancel$/.test(c.req.path)
    && !/^\/api\/(?:rich-menus\/[^/]+\/image|rich-menu-groups\/[^/]+\/pages\/[^/]+\/image)$/.test(c.req.path);
  const contentType=c.req.header('content-type')??'';
  if(!jsonDefinition && contentType && !/^(?:application\/(?:[\w.+-]+\+)?json|text\/plain)(?:\s*;|$)/i.test(contentType))return next();
  const text=await readBoundedText(c.req.raw,LINE_MESSAGE_BOUNDARY_MAX_BYTES);
  if(text===null)return c.json({success:false,error:'送信内容が大きすぎます'},413);
  c.req.raw=new Request(c.req.raw,{body:text});
  // 通常の本文では深いJSON解析・文字列ごとのURL解析を省く。
  // percent/Unicode表記とドット区間は、既存の回避防止検査を維持するため解析へ回す。
  const candidateText=text.replace(/\\+[nrt]|[\n\r\t]/g,'').replace(/\\+/g,'/').replace(/\/+/g,'/');
  if(!/api\/hq\/media|api%2fhq%2fmedia|%[0-9a-f]{2}|\/u[0-9a-f]{4}|\/\.\.?\//i.test(candidateText))return next();
  let body:unknown;try{body=JSON.parse(text);}catch{return next();}
  if(!hqMediaPreviewUrls(body).length)return next();
  const publicationSave=c.req.method==='POST'&&/^\/api\/hq\/(broadcasts|templates)$/.test(c.req.path)||c.req.method==='PATCH'&&/^\/api\/hq\/(broadcasts|templates)\/[^/]+$/.test(c.req.path);
  if(publicationSave)return next();
  return hqMediaPreviewNotDeliverable(c);
};

/** 本文以外（保存済み定義・外部取込）も同じ理由で拒否する。 */
export function hqMediaPreviewNotDeliverable(c: Context<Env>) {
  return c.json({success:false,code:'HQ_MEDIA_PREVIEW_NOT_DELIVERABLE',error:HQ_MEDIA_PREVIEW_NOT_DELIVERABLE_MESSAGE},422);
}
