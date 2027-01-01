import { canonicalAllergyOptions } from './allergy-state.js';
import {
 reservationAllergyOrigin,
 resolveRestaurantReservationAllergyNotice,
 snapshotAllergyOf,
 type CustomerAllergyAnswer,
 type FriendAllergyReadStatus,
 type RestaurantReservationAllergy,
 type RestaurantReservationAllergyNoticeKind,
} from './restaurant-reservation-allergies.js';
import { allergyValues } from './fixed-friend-fields.js';
import { maskPhone } from './phone.js';
/** 共通盤。保存先・状態・版は種類ごとの既存契約を保つ。 */
export type ReservationAxis = 'resource' | 'floor' | 'list' | 'month';
export type DiningSnapshot = { allergy: string | null; allergyValues?:string[]; anniversary: string | null; seatPreference: string | null; courseId: string | null; courseAllergens?: string[]; capturedAt: string; currentCapturedAt?:string; guestCount?:number; /** お店が書き換える前の、お客さまのアレルギーの答え。書き換えていない予約には無い。 */customerAnswer?:CustomerAllergyAnswer; /** 以前の控えで、お客さまの答えとお店の変更を分けられない。 */customerAnswerUnknown?:boolean; original?:DiningSnapshot };
export interface ReservationBoardEntry {
 id: string; kind: 'people' | 'seats'; version: number; scopeId: string;
 startsAt: string; endsAt: string; status: string; customerName: string;
 guestCount: number; resourceIds: string[]; resourceLabel: string | null;
 allergyState?:'unset'|'none'|'present'; allergyNoticeKind?: RestaurantReservationAllergyNoticeKind; allergenOverlap?:string[]; contactLabel?:string|null; currentAllergy?:string|null; allergies?: RestaurantReservationAllergy[] | null; friendAllergy?: unknown; friendAllergyStatus?: FriendAllergyReadStatus | null; courseAllergens?: string[] | null; source: string; entryPoint?: string | null; courseName: string | null; note: string | null; dining: DiningSnapshot | null;
 holdExpiresAt: string | null; arrivedAt?: string | null; departedAt?: string | null;
 attendanceWarning?: {code:'future_reservation';requiresConfirmation:true;reservationDate:string;today:string;timezone:string;startsAt:string} | null;
}
export interface ReservationBoardResource { id: string; label: string; active: boolean; capacity: number; groupLabel?: string; }
export interface ReservationBoardPage { entries: ReservationBoardEntry[]; total: number; limit: number; offset: number; }
export type ReservationBoardMove =
 | {kind:'people';expectedVersion:number;startsAt:string;staffId?:string}
 | {kind:'seats';expectedVersion:number;startsAt:string;endsAt:string;tableId:string|null;guestCount?:number};
export interface RestaurantFloor {
 id:string;storeId:string;name:string;width:number;height:number;version:number;
 kind?:'floor'|'area';parentFloorId?:string|null;sortOrder?:number;
 outline: Array<{x:number;y:number}>;
 fixtures: Array<{id:string;kind:'wall'|'entrance'|'kitchen'|'toilet'|'window';x:number;y:number;width:number;height:number}>;
 tables: Array<{joinGroup?:string|null;id:string;x:number;y:number;width:number;height:number;rotation:number;shape:'rectangle'|'circle'|'long'|'counter'|'sofa';seatType?:string;seatDetailType?:string;minCapacity?:number;maxCapacity?:number;smokingPolicy?:'non_smoking'|'smoking'|'heated_tobacco';shoesAllowed?:boolean;partition?:'open'|'semi_private'|'private';acceptsReservations?:boolean;visibleOnMap?:boolean;chairArrangement?:'both'|'one'|'all';chairSide?:'top'|'right'|'bottom'|'left'}>;
}
export type RestaurantFloorWrite = Omit<RestaurantFloor,'version'> & {expectedVersion:number};
/** visited は来店。退店済みは卓を解放し、予定終了は記録として維持する。 */
export function reservationOccupies(status:string,holdExpiresAt:string|null,now=Date.now(),departedAt:string|null=null):boolean {
 return departedAt===null && !['cancelled','no_show'].includes(status) && !(status==='pending'&&holdExpiresAt!==null&&Date.parse(reservationInstant(holdExpiresAt))<=now);
}
export function reservationInstant(value:unknown):string {
 const raw=String(value);
 return /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/.test(raw)&&!/Z$|[+-]\d{2}:?\d{2}$/i.test(raw)?raw.replace(' ','T')+'Z':raw;
}
/** 予約の控えを読む。row を渡すと、お客さまの答えの出どころも今の値と照らして決める。 */
export function diningSnapshot(value:unknown,row?:{allergy_note?:unknown;line_uid?:unknown}):DiningSnapshot|null {
 if(typeof value!=='string')return null;
 try {const {customerAnswer,customerAnswerUnknown,...snapshot} = JSON.parse(value) as DiningSnapshot; const origin=row?reservationAllergyOrigin({...snapshot,...(customerAnswer===undefined?{}:{customerAnswer}),...(customerAnswerUnknown?{customerAnswerUnknown}:{})},row):{...(customerAnswer===undefined?{}:{customerAnswer}),...(customerAnswerUnknown?{customerAnswerUnknown}:{})}; return { ...snapshot, ...origin, allergy: allergyValues(snapshot.allergy).join('・') || null, allergyValues:allergyValues(snapshot.allergy) };}catch{return null;}
}
function parseStructuredAllergies(raw: unknown): RestaurantReservationAllergy[] | null {
 if (Array.isArray(raw) && raw.every(item => item && typeof item === 'object' && (item.kind === 'option' || item.kind === 'other') && typeof item.value === 'string')) {
  return raw as RestaurantReservationAllergy[];
 }
 if (typeof raw === 'string') {
  try { return parseStructuredAllergies(JSON.parse(raw)); } catch { return null; }
 }
 return null;
}
function parseCourseAllergens(raw: unknown): string[] {
 if (Array.isArray(raw)) return raw.filter((item): item is string => typeof item === 'string');
 if (typeof raw === 'string') {
  try { return parseCourseAllergens(JSON.parse(raw)); } catch { return []; }
 }
 return [];
}
export function seatBoardEntry(r:Record<string,unknown>):ReservationBoardEntry {
 let links:string[]=[];try{links=JSON.parse(String(r.table_ids_json??'[]'));}catch{/* old rows */}
 const allergies = parseStructuredAllergies(r.allergies) ?? parseStructuredAllergies(r.allergies_json);
 const dining =
  diningSnapshot(r.dining_snapshot_json,{allergy_note:r.allergy_note??r.currentAllergy??null,line_uid:r.line_uid})
  ?? (r.dining && typeof r.dining === 'object' ? (r.dining as DiningSnapshot) : null);
 const courseAllergens = canonicalAllergyOptions([
  ...parseCourseAllergens(r.course_allergens_json ?? r.courseAllergens),
  ...(dining?.courseAllergens ?? []),
 ]);
 const friendAllergyStatus: FriendAllergyReadStatus =
  r.friend_allergy_status === 'unreadable' || r.friendAllergyStatus === 'unreadable' ? 'unreadable' : 'ready';
 const friendAllergy =
  r.friend_allergy !== undefined ? r.friend_allergy : r.friendAllergy !== undefined ? r.friendAllergy : null;
 const allergyNote = typeof r.allergy_note === 'string' ? r.allergy_note : typeof r.currentAllergy === 'string' ? r.currentAllergy : null;
 const courseName = r.course_name ? String(r.course_name) : null;
 const notice = resolveRestaurantReservationAllergyNotice({
  allergies,
  allergyNote,
  customerAnswer: dining?.customerAnswer,
  customerAnswerUnknown: dining?.customerAnswerUnknown,
  friendAllergy,
  friendAllergyStatus,
  snapshotAllergy: snapshotAllergyOf(dining),
  courseAllergens,
  courseName,
 });
 const allergyState: 'unset' | 'none' | 'present' =
  notice.kind === 'danger' ? 'present' : notice.kind === 'none' || notice.kind === 'friend_caution' ? 'none' : 'unset';
 const entryPoint=typeof r.entry_point==='string'&&r.entry_point?r.entry_point:typeof r.entryPoint==='string'&&r.entryPoint?r.entryPoint:null;
 return {id:String(r.id),kind:'seats',version:Number(r.customer_version??1),scopeId:String(r.store_id),
 startsAt:reservationInstant(r.startsAt ?? r.starts_at),endsAt:reservationInstant(r.endsAt ?? r.ends_at),status:String(r.status),customerName:String(r.customerName ?? r.customer_name),
 guestCount:Number(r.guestCount ?? r.guest_count),resourceIds:links.length?links:r.table_id?[String(r.table_id)]:[],resourceLabel:r.table_label?String(r.table_label):null,
 allergyState,allergyNoticeKind:notice.kind,allergenOverlap:notice.courseOverlap,allergies,friendAllergy,friendAllergyStatus,courseAllergens,contactLabel:r.line_uid?'LINE UID':r.customer_phone?maskPhone(String(r.customer_phone)):'電話未登録',currentAllergy:allergyNote,source:String(r.source),entryPoint,courseName,note:r.note?String(r.note):null,
 arrivedAt:r.arrived_at?reservationInstant(r.arrived_at):null,departedAt:r.departed_at?reservationInstant(r.departed_at):null,dining,holdExpiresAt:r.hold_expires_at?reservationInstant(r.hold_expires_at):null};
}
export function peopleBoardEntry(r:Record<string,unknown>):ReservationBoardEntry {
 return {id:String(r.id),kind:'people',version:Number(r.lock_version??0),scopeId:String(r.line_account_id),
 startsAt:reservationInstant(r.starts_at),endsAt:reservationInstant(r.ends_at),status:String(r.status),customerName:String(r.customer_name??'—'),
 guestCount:1,resourceIds:r.staff_id?[String(r.staff_id)]:[],resourceLabel:r.staff_name?String(r.staff_name):null,
 source:String(r.source??'line'),courseName:r.menu_name?String(r.menu_name):null,note:r.customer_note?String(r.customer_note):null,dining:null,holdExpiresAt:null};
}

export type FloorBox = { x: number; y: number; width: number; height: number; rotation?: number };
/** 回転した卓の四隅。表示と保存の境界検査で同じ形を使う。 */
export function floorBoxCorners(box: FloorBox): Array<{x:number;y:number}> {
 const angle=(box.rotation??0)*Math.PI/180, c=Math.cos(angle),s=Math.sin(angle);
 const cx=box.x+box.width/2,cy=box.y+box.height/2;
 return [[-1,-1],[1,-1],[1,1],[-1,1]].map(([dx,dy])=>({x:cx+dx*box.width/2*c-dy*box.height/2*s,y:cy+dx*box.width/2*s+dy*box.height/2*c}));
}
export function floorBoxInside(box:FloorBox,width:number,height:number):boolean {
 return floorBoxCorners(box).every(p=>p.x>=-1e-6&&p.y>=-1e-6&&p.x<=width+1e-6&&p.y<=height+1e-6);
}
/** 分離軸で回転後の重なりを検査。接するだけの卓は重なりに数えない。 */
export function floorBoxesOverlap(a:FloorBox,b:FloorBox):boolean {
 const ac=floorBoxCorners(a),bc=floorBoxCorners(b);
 return [ac,bc].every(points=>points.slice(0,2).every((p,i)=>{
  const next=points[i+1],axis={x:next.y-p.y,y:p.x-next.x};
  const project=(ps:typeof points)=>ps.map(q=>q.x*axis.x+q.y*axis.y),ap=project(ac),bp=project(bc);
  return Math.min(Math.max(...ap),Math.max(...bp))-Math.max(Math.min(...ap),Math.min(...bp))>1e-6;
 }));
}
