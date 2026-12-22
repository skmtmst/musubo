import {GapError} from '../../../services/gap-common.js';
const allowed=`SELECT 1 FROM staff_members WHERE id=? AND is_active=1 AND role IN('owner','admin') AND access_level='full' AND tenant_id=?`;
export async function requireAdmin(db:D1Database,tenant:string,actor:string){
 if(!await db.prepare(allowed).bind(actor,tenant).first())throw new GapError('stripe_test_admin_required',403);
}
export function adminFence(db:D1Database,tenant:string,actor:string){
 return db.prepare(`SELECT json(CASE WHEN EXISTS(${allowed}) THEN 'true' ELSE 'stripe_test_admin_changed' END)`).bind(actor,tenant);
}
export async function requireAccountAdmin(db:D1Database,account:string,actor:string){
 const row=await db.prepare('SELECT tenant_id FROM line_accounts WHERE id=? AND is_active=1').bind(account).first<{tenant_id:string|null}>();
 if(!row?.tenant_id)throw new GapError('stripe_test_scope_unavailable',409);
 await requireAdmin(db,row.tenant_id,actor);
}
