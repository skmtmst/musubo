import {GapError} from '../../../services/gap-common.js';
import {makeupStorageConflict} from './access.js';
export interface Credit {[key:string]:unknown;id:string;line_account_id:string;friend_id:string;source_event_id:string;status:string;version:number;expires_at:string;rule_snapshot_json:string;manual_test_mode:number|null}
export interface Receipt {request_json:string;after_json:string;actor_id:string}
export function reasonOf(body:Record<string,unknown>){
 if(typeof body.reason!=='string'||!body.reason.trim()||body.reason.length>500)throw new GapError('reason_required');
 return body.reason.trim();
}
export async function expiryOf(db:D1Database,value:unknown){
 if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?(Z|[+-]\d{2}:\d{2})$/.test(value)||!Number.isFinite(Date.parse(value)))throw new GapError('invalid_makeup_expiry');
 const [year,month,day]=value.slice(0,10).split('-').map(Number),calendar=new Date(value.slice(0,10)+'T00:00:00Z');
 if(calendar.getUTCFullYear()!==year||calendar.getUTCMonth()+1!==month||calendar.getUTCDate()!==day)throw new GapError('invalid_makeup_expiry');
 const [hour,minute,second]=value.slice(11,19).split(':').map(Number);
 const zone=value.endsWith('Z')?null:value.slice(-6),offsetHour=zone?Number(zone.slice(1,3)):0,offsetMinute=zone?Number(zone.slice(4,6)):0;
 if(hour>23||minute>59||second>59||offsetHour>14||offsetMinute>59||(offsetHour===14&&offsetMinute!==0))throw new GapError('invalid_makeup_expiry');
 const normalized=new Date(Date.parse(value)).toISOString();
 const parsed=await db.prepare('SELECT julianday(?) original,julianday(?) normalized').bind(value,normalized).first<{original:number|null;normalized:number|null}>();
 if(parsed?.original==null||parsed.normalized==null)throw new GapError('invalid_makeup_expiry');
 return normalized;
}
export async function replay(db:D1Database,a:string,key:string,request:string,actor:string){
 const row=await db.prepare('SELECT request_json,after_json,actor_id FROM booking_makeup_operations WHERE line_account_id=? AND request_key=?').bind(a,key).first<Receipt>();
 if(!row)return null;
 if(row.request_json!==request||row.actor_id!==actor)throw new GapError('idempotency_conflict',409);
 return JSON.parse(row.after_json) as {credit:Credit;operationId:string;dryRun:true;sent:false};
}
export function history(db:D1Database,a:string,id:string,creditId:string,friend:string,kind:string,key:string,request:string,version:number|null,reason:string,actor:string,before:Credit|null,after:Credit){
 const data={credit:after,operationId:id,dryRun:true,sent:false};
 return {data,statement:db.prepare(`INSERT INTO booking_makeup_operations(id,line_account_id,credit_id,credit_id_history,friend_id,kind,request_key,request_json,expected_version,reason,actor_id,before_json,after_json,created_at)
 VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).bind(id,a,creditId,creditId,friend,kind,key,request,version,reason,actor,before?JSON.stringify(before):null,JSON.stringify(data),new Date().toISOString())};
}
export async function commitManual(db:D1Database,a:string,key:string,request:string,actor:string,statements:D1PreparedStatement[]){
 try{await db.batch(statements);}catch(error){
  const previous=await replay(db,a,key,request,actor);if(previous)return previous;
  if(makeupStorageConflict(error))throw new GapError('makeup_conflict',409);
  throw new GapError('makeup_unavailable',503);
 }
 return null;
}
