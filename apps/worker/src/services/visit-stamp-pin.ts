import {getStaffById} from '@line-crm/db';
import type {VisitStampPinStatus} from '@line-crm/shared';
import type {Env} from '../worker-env.js';
import {getVisibleLineAccountScope} from './account-access.js';
import {StampError} from './visit-stamp-rules.js';

const hex=(b:ArrayBuffer)=>Array.from(new Uint8Array(b),n=>n.toString(16).padStart(2,'0')).join('');
export async function stampPinHash(pin:string,salt:string):Promise<string> {
  const key=await crypto.subtle.importKey('raw',new TextEncoder().encode(pin),'PBKDF2',false,['deriveBits']);
  return hex(await crypto.subtle.deriveBits({name:'PBKDF2',hash:'SHA-256',salt:new TextEncoder().encode(salt),iterations:100000},key,256));
}
export async function setStampPin(db:D1Database,accountId:string,staffId:string,pin:string) {
  if(typeof pin!=='string'||!/^\d{4}$/.test(pin))throw new StampError('暗証番号は4桁です');
  const others=(await db.prepare('SELECT staff_id,salt,hash FROM visit_stamp_staff_pins WHERE line_account_id=? AND staff_id<>?').bind(accountId,staffId).all<{staff_id:string;salt:string;hash:string}>()).results;
  for(const r of others)if(await stampPinHash(pin,r.salt)===r.hash)throw new StampError('この店では別の店員が同じ暗証番号を使っています',409);
  const salt=crypto.randomUUID(),hash=await stampPinHash(pin,salt);
  await db.prepare(`INSERT INTO visit_stamp_staff_pins(line_account_id,staff_id,salt,hash) VALUES(?,?,?,?)
    ON CONFLICT(line_account_id,staff_id) DO UPDATE SET salt=excluded.salt,hash=excluded.hash,attempts=0,locked_until=NULL,updated_at=datetime('now')`).bind(accountId,staffId,salt,hash).run();
}
/** 店員ごとの暗証番号が設定済みかだけを返す（番号とその手がかりは返さない）。 */
export async function stampPinStatuses(db:D1Database,accountId:string):Promise<VisitStampPinStatus[]> {
  return (await db.prepare(`SELECT staff_id,CASE WHEN locked_until IS NOT NULL AND julianday(locked_until)>julianday('now') THEN 1 ELSE 0 END AS locked FROM visit_stamp_staff_pins WHERE line_account_id=? ORDER BY staff_id`).bind(accountId).all<{staff_id:string;locked:number}>()).results
    .map(r=>({staffId:r.staff_id,configured:true as const,locked:r.locked===1}));
}
export async function verifyStampPin(db:D1Database,accountId:string,staffId:string,pin:string):Promise<void> {
  if(typeof pin!=='string'||!/^\d{4}$/.test(pin))throw new StampError('暗証番号は4桁です');
  const result=await db.prepare(`UPDATE visit_stamp_staff_pins SET attempts=CASE WHEN julianday(locked_until)<=julianday('now') THEN 1 ELSE attempts+1 END,
    locked_until=CASE WHEN julianday(locked_until)<=julianday('now') THEN NULL ELSE locked_until END
    WHERE line_account_id=? AND staff_id=? AND (locked_until IS NULL OR julianday(locked_until)<=julianday('now'))
    RETURNING salt,hash,attempts`).bind(accountId,staffId).first<{salt:string;hash:string;attempts:number}>();
  if(!result)throw new StampError('暗証番号を確認できません。店員へお知らせください',429);
  if(result.attempts>5){await db.prepare("UPDATE visit_stamp_staff_pins SET locked_until=datetime('now','+15 minutes') WHERE line_account_id=? AND staff_id=? AND salt=?").bind(accountId,staffId,result.salt).run();throw new StampError('試行回数の上限です。15分後に確認してください',429);}
  const hash=await stampPinHash(pin,result.salt);let differs=0;for(let i=0;i<hash.length;i++)differs|=hash.charCodeAt(i)^result.hash.charCodeAt(i);
  if(differs){if(result.attempts>=5)await db.prepare("UPDATE visit_stamp_staff_pins SET locked_until=datetime('now','+15 minutes') WHERE line_account_id=? AND staff_id=? AND salt=?").bind(accountId,staffId,result.salt).run();throw new StampError('暗証番号が違います',403);}
  await db.prepare('UPDATE visit_stamp_staff_pins SET attempts=0,locked_until=NULL WHERE line_account_id=? AND staff_id=? AND salt=? AND attempts=?').bind(accountId,staffId,result.salt,result.attempts).run();
}
export async function identifyStampStaff(db:D1Database,accountId:string,pin:string) {
 if(typeof pin!=='string'||!/^\d{4}$/.test(pin))throw new StampError('暗証番号は4桁です');
 await db.prepare('INSERT OR IGNORE INTO visit_stamp_pin_attempts(line_account_id) VALUES(?)').bind(accountId).run();
 const attempt=await db.prepare(`UPDATE visit_stamp_pin_attempts SET attempts=CASE WHEN julianday(locked_until)<=julianday('now') THEN 1 ELSE attempts+1 END,
 locked_until=CASE WHEN julianday(locked_until)<=julianday('now') THEN NULL ELSE locked_until END
 WHERE line_account_id=? AND (locked_until IS NULL OR julianday(locked_until)<=julianday('now')) RETURNING attempts`).bind(accountId).first<{attempts:number}>();
 if(!attempt)throw new StampError('試行回数の上限です。15分後に確認してください',429);
 if(attempt.attempts>5){await db.prepare("UPDATE visit_stamp_pin_attempts SET locked_until=datetime('now','+15 minutes') WHERE line_account_id=? AND attempts>=? AND locked_until IS NULL").bind(accountId,attempt.attempts).run();throw new StampError('試行回数の上限です。15分後に確認してください',429);}
 const rows=(await db.prepare(`SELECT p.* FROM visit_stamp_staff_pins p JOIN staff_members s ON s.id=p.staff_id JOIN line_accounts a ON a.id=p.line_account_id
 WHERE p.line_account_id=? AND s.is_active=1 AND s.tenant_id=a.tenant_id AND s.access_level<>'read_only'`).bind(accountId).all<{staff_id:string;salt:string;hash:string}>()).results;
 const matches=[];
 for(const row of rows){const member=await getStaffById(db,row.staff_id);if(!member)continue;
  if(!(await getVisibleLineAccountScope(db,{id:member.id,name:member.name,role:member.role,tenantId:member.tenant_id!,readOnly:false})).ids.includes(accountId))continue;
  if(await stampPinHash(pin,row.salt)===row.hash)matches.push(member);
 }
 if(matches.length!==1){if(attempt.attempts>=5)await db.prepare("UPDATE visit_stamp_pin_attempts SET locked_until=datetime('now','+15 minutes') WHERE line_account_id=?").bind(accountId).run();
  throw new StampError(matches.length?'暗証番号が重複しています。管理者へお知らせください':'暗証番号が違います',matches.length?409:403);}
 await verifyStampPin(db,accountId,matches[0].id,pin);
 await db.prepare('UPDATE visit_stamp_pin_attempts SET attempts=0,locked_until=NULL WHERE line_account_id=? AND attempts=?').bind(accountId,attempt.attempts).run();
 return matches[0];
}
