import { couponDate,couponPayloadError,readRestaurantFollowupCard,buildRestaurantFollowupCard,reservationInstant,
 type RestaurantFollowupTrigger,type RestaurantFollowupVariable,type RestaurantFollowupPart,type RestaurantFollowupEngineBoard,type RestaurantFollowupCouponProblem } from '@line-crm/shared';
import { normalizeTimeZone,tzDateStr,tzHHMM } from './availability.js';
import { restaurantLiffBase } from './restaurant-followup-delivery-variables.js';
import { readStoreGoogleProfile } from './restaurant-store-google-profile.js';
import { resolveMusuboCommonVarsAt } from './google-common-vars.js';

/** 送る1通が、どの店の・どの予約の・いつの案内か。 */
export interface RestaurantFollowupMessageScope {
 trigger:RestaurantFollowupTrigger;storeId:string;accountId:string;sentAt:Date;
 visit:{starts_at:string;guest_count:number;course_name:string|null;timezone:string}|null;
 waitlistId?:string;defaultLiffUrl?:string;
 /** テスト送信。実際の予約のページは開かせず、見本の行き先にする。 */
 sample?:boolean;
}
type Values=Partial<Record<RestaurantFollowupVariable,string>>;
const used=(content:string)=>new Set([...content.matchAll(/\{\{\s*var\.(restaurant_[a-z_]+)\s*\}\}/g)].map(match=>match[1] as RestaurantFollowupVariable));

/** 「1月3日（日）」。店の時間帯の暦日で書く。 */
export function restaurantVisitDate(iso:string,timezone:string):string{
 const [year,month,day]=tzDateStr(normalizeTimeZone(timezone),new Date(iso)).split('-').map(Number);
 return `${month}月${day}日（${'日月火水木金土'[new Date(Date.UTC(year,month-1,day)).getUTCDay()]}）`;
}
/** 「18時30分」。ちょうどの時刻は「18時」。 */
export function restaurantVisitTime(iso:string,timezone:string):string{
 const [hour,minute]=tzHHMM(normalizeTimeZone(timezone),new Date(iso)).split(':').map(Number);
 return `${hour}時${minute?`${minute}分`:''}`;
}
function visitDay(iso:string,timezone:string,sentAt:Date):string{
 const at=(date:Date)=>Date.parse(`${tzDateStr(normalizeTimeZone(timezone),date)}T00:00:00Z`);
 const days=(at(new Date(iso))-at(sentAt))/86_400_000;
 return days===0?'本日':days===1?'明日':restaurantVisitDate(iso,timezone);
}

/** その店のGoogleの電話を先に使い、無ければ共通情報の電話を使う。LINE公式アカウントにつながる店は1つだけ。 */
async function storePhone(db:D1Database,scope:RestaurantFollowupMessageScope):Promise<string>{
 const google=(await readStoreGoogleProfile(db,scope.storeId,scope.accountId))?.phone?.trim();
 if(google)return google;
 const resolved=await resolveMusuboCommonVarsAt(db,scope.accountId,['store_phone'],scope.sentAt.toISOString());
 return resolved.ok?(resolved.values.store_phone??'').trim():'';
}
function telephoneLink(phone:string):string{
 const digits=phone.normalize('NFKC').replace(/[^\d+]/g,'');
 return /^\+?\d{6,15}$/.test(digits)?`tel:${digits}`:'';
}
async function bookingPages(db:D1Database,scope:RestaurantFollowupMessageScope):Promise<{booking:string;reserve:string}>{
 if(scope.sample)return {booking:'https://example.com/?test=reservation',reserve:'https://example.com/?test=reserve'};
 const base=await restaurantLiffBase(db,scope.accountId,scope.defaultLiffUrl);
 if(!base)return {booking:'',reserve:''};
 const read=()=>db.prepare('SELECT l.token FROM rt_reservation_links l JOIN rt_stores s ON s.id=l.store_id WHERE l.store_id=? AND s.line_account_id=?').bind(scope.storeId,scope.accountId).first<{token:string}>();
 let link=await read();
 if(!link){
  // 標準の予約確認と同じ入口を使う。並行して作られた時は先の入口に合わせる。
  await db.prepare('INSERT OR IGNORE INTO rt_reservation_links(store_id,token) SELECT id,? FROM rt_stores WHERE id=? AND line_account_id=?').bind(crypto.randomUUID(),scope.storeId,scope.accountId).run();
  link=await read();
 }
 if(!link)return {booking:'',reserve:''};
 const page=(extra:Record<string,string>)=>`${base}/?${new URLSearchParams({page:'restaurant',token:link.token,...extra})}`;
 return {booking:page({view:'mine'}),reserve:page({})};
}

/** 本文が使う差し込みだけを用意する。値が無い任意の項目は空にし、知らない値は作らない。 */
async function variables(db:D1Database,scope:RestaurantFollowupMessageScope,keys:ReadonlySet<RestaurantFollowupVariable>):Promise<Values>{
 const values:Values={};
 const visit=scope.visit;
 if(visit){
  const iso=reservationInstant(visit.starts_at),guests=Number.isSafeInteger(visit.guest_count)&&visit.guest_count>0?`${visit.guest_count}名さま`:'';
  const time=restaurantVisitTime(iso,visit.timezone);
  values.restaurant_visit_date=restaurantVisitDate(iso,visit.timezone);
  values.restaurant_visit_day=visitDay(iso,visit.timezone,scope.sentAt);
  values.restaurant_visit_time=`${time}から${guests}`;
  values.restaurant_visit_datetime=`${values.restaurant_visit_date}${time}から`;
  values.restaurant_visit_guests=guests;
  values.restaurant_visit_summary=`${values.restaurant_visit_day}${time}から${guests?`${guests}で`:''}`;
  values.restaurant_course=visit.course_name?.trim()??'';
 }
 if(keys.has('restaurant_phone')||keys.has('restaurant_tel')){
  const phone=await storePhone(db,scope),tel=telephoneLink(phone);
  values.restaurant_phone=tel?phone:'';values.restaurant_tel=tel;
 }
 if(keys.has('restaurant_booking_url')||keys.has('restaurant_reserve_url')){
  const pages=await bookingPages(db,scope);
  values.restaurant_booking_url=pages.booking;values.restaurant_reserve_url=pages.reserve;
 }
 if(keys.has('restaurant_hold_until')){
  const wait=scope.waitlistId?await db.prepare('SELECT hold_expires_at FROM rt_seat_waitlist WHERE id=? AND store_id=?').bind(scope.waitlistId,scope.storeId).first<{hold_expires_at:string|null}>():null;
  const until=wait?.hold_expires_at&&visit?reservationInstant(wait.hold_expires_at):'';
  values.restaurant_hold_until=until&&visit?`${restaurantVisitDate(until,visit.timezone)}${restaurantVisitTime(until,visit.timezone)}まで`:'';
 }
 return values;
}

/** 値が空の行とボタンを、展開する前に取り除く。題だけ・押せないボタンだけを残さない。 */
function prune(node:unknown,values:Values):unknown{
 const empty=(value:unknown)=>{const key=typeof value==='string'?/^\{\{\s*var\.(restaurant_[a-z_]+)\s*\}\}$/.exec(value)?.[1]:undefined;return !!key&&values[key as RestaurantFollowupVariable]==='';};
 const gone=(value:unknown):boolean=>{
  if(!value||typeof value!=='object')return false;
  const item=value as Record<string,unknown>,action=item.action as Record<string,unknown>|undefined;
  if(item.type==='button')return empty(action?.uri);
  if(item.type==='text')return empty(item.text);
  return item.type==='box'&&item.layout==='baseline'&&Array.isArray(item.contents)&&item.contents.some(gone);
 };
 if(Array.isArray(node))return node.filter(item=>!gone(item)).map(item=>prune(item,values));
 if(!node||typeof node!=='object')return node;
 const next=Object.fromEntries(Object.entries(node).map(([key,item])=>[key,prune(item,values)]));
 const footer=next.footer as {contents?:unknown[]}|undefined;
 if(next.type==='bubble'&&Array.isArray(footer?.contents)&&!footer.contents.length)delete next.footer;
 return next;
}

/** クーポンをその店のお客さまへ今送れるか。送れない時は理由を返す。 */
export async function restaurantFollowupCouponProblem(db:D1Database,accountId:string,couponId:string,now:Date):Promise<string|null>{
 const coupon=await db.prepare("SELECT published_version,payload_json,coupon_stopped_at FROM broadcast_message_assets WHERE id=? AND line_account_id=? AND kind='coupon'")
  .bind(couponId,accountId).first<{published_version:number|null;payload_json:string;coupon_stopped_at:string|null}>();
 if(!coupon)return '選んだクーポンが見つかりません。選び直してください';
 if(coupon.coupon_stopped_at)return '選んだクーポンは停止中です。選び直してください';
 if(!(Number(coupon.published_version)>0))return '選んだクーポンはまだ公開していません。公開するか、選び直してください';
 let payload:{startsAt?:unknown;endsAt?:unknown};
 try{payload=JSON.parse(coupon.payload_json) as typeof payload;}catch{payload={};}
 if(couponPayloadError(payload))return '選んだクーポンの内容を確認できません。選び直してください';
 if(now.getTime()<couponDate(String(payload.startsAt)))return '選んだクーポンは利用期間の前です。選び直してください';
 if(now.getTime()>=couponDate(String(payload.endsAt)))return '選んだクーポンは期限が切れています。選び直してください';
 return null;
}
/** 内容が選んでいるクーポン。この画面で作ったカードだけを見る。 */
export function restaurantFollowupCouponId(trigger:RestaurantFollowupTrigger,parts:readonly RestaurantFollowupPart[]):string{
 for(const part of parts){const id=readRestaurantFollowupCard(trigger,part.messageType,part.messageContent)?.couponId;if(id)return id;}
 return '';
}

/** 選んだクーポンを今送れない行。店が気づけるよう、送る前から画面に出す。 */
export async function readRestaurantFollowupCouponProblems(db:D1Database,accountId:string,board:Pick<RestaurantFollowupEngineBoard,'engines'|'legacyContents'>):Promise<RestaurantFollowupCouponProblem[]>{
 const problems:RestaurantFollowupCouponProblem[]=[],now=new Date();
 for(const legacy of board.legacyContents){
  const engine=board.engines.find(item=>item.trigger===legacy.trigger&&item.engine!=='scenario');
  const couponId=restaurantFollowupCouponId(legacy.trigger,(engine?engine.editorContent:legacy.content)?.messageParts??[]);
  const reason=couponId?await restaurantFollowupCouponProblem(db,accountId,couponId,now):null;
  if(reason)problems.push({trigger:legacy.trigger,couponId,reason});
 }
 return problems;
}

/** 3つの送り手とテスト送信が、展開の直前に同じ準備を通す。 */
export async function prepareRestaurantFollowupMessage(db:D1Database,scope:RestaurantFollowupMessageScope,messageType:string,messageContent:string,altText=''):Promise<{content:string;vars:Record<string,string>}>{
 let content=messageContent;
 const card=readRestaurantFollowupCard(scope.trigger,messageType,content);
 if(card?.couponId&&await restaurantFollowupCouponProblem(db,scope.accountId,card.couponId,scope.sentAt))content=buildRestaurantFollowupCard(scope.trigger,{...card,couponId:''});
 const keys=used(`${content}\n${altText}`);
 if(!keys.size)return {content,vars:{}};
 const values=await variables(db,scope,keys);
 if(messageType==='flex'){try{content=JSON.stringify(prune(JSON.parse(content),values));}catch{/* 読めない中身は、今までどおり送信口の検査に任せる。 */}}
 return {content,vars:Object.fromEntries(Object.entries(values).filter((entry):entry is [string,string]=>entry[1]!==undefined))};
}
