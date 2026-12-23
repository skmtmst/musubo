import {GapError} from '../../../services/gap-common.js';
export interface MakeupTestEnv {DEPLOY_ENV?:string;BOOKING_MAKEUP_TEST_ENABLED?:string}
export interface MakeupActor {id:string;role:string;readOnly?:boolean}
export function requireMakeupTest(env:MakeupTestEnv){
 if(env.DEPLOY_ENV!=='staging'||env.BOOKING_MAKEUP_TEST_ENABLED!=='true')throw new GapError('makeup_test_environment_required',503);
}
export const deleting=`EXISTS(SELECT 1 FROM operation_audit d WHERE d.target_kind='customer_deletion' AND d.action IN('deleting','retryable') AND d.id='customer-delete:friend_data:'||d.friend_id AND d.friend_id=f.id)`;
export const eligibleFriend=`SELECT 1 FROM friends f WHERE f.id=? AND f.line_account_id=? AND NOT ${deleting}`;
export function fence(db:D1Database,condition:string,args:unknown[]=[]){return db.prepare(`SELECT json(CASE WHEN (${condition}) THEN 'true' ELSE 'makeup_conflict' END)`).bind(...args);}
function allowed(admin:boolean){return `SELECT 1 FROM staff_members s JOIN line_accounts a ON a.tenant_id=s.tenant_id
 WHERE a.id=? AND a.is_active=1 AND s.id=? AND s.is_active=1 AND s.access_level='full' AND s.role IN(${admin?"'owner','admin'":"'owner','admin','staff'"})
 AND (s.account_scope='all' OR EXISTS(SELECT 1 FROM staff_account_scopes x WHERE x.staff_id=s.id AND x.line_account_id=a.id))
 AND (s.role IN('owner','admin') OR EXISTS(SELECT 1 FROM json_each(s.permission_keys) WHERE value='/booking/bookings'))`;}
export async function requireMakeupActor(db:D1Database,account:string,actor:MakeupActor,admin=false){
 if(actor.readOnly||!['owner','admin','staff'].includes(actor.role)||(admin&&!['owner','admin'].includes(actor.role))||!await db.prepare(allowed(admin)).bind(account,actor.id).first())throw new GapError('forbidden',403);
}
export function actorFence(db:D1Database,account:string,actor:MakeupActor,admin=false){return fence(db,`EXISTS(${allowed(admin)})`,[account,actor.id]);}
export function friendFence(db:D1Database,account:string,friend:string){return fence(db,`EXISTS(${eligibleFriend})`,[friend,account]);}
export function makeupStorageConflict(error:unknown){return /malformed JSON|makeup_.*conflict|UNIQUE constraint|CHECK constraint failed: ok\s*=\s*1/.test(String(error));}
