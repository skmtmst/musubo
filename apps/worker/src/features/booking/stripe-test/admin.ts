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
 if(!await db.prepare(accountAllowed).bind(account,actor).first())throw new GapError('stripe_test_admin_required',403);
}

const accountAllowed=`SELECT 1 FROM staff_members m JOIN line_accounts a ON a.tenant_id=m.tenant_id JOIN tenants t ON t.id=a.tenant_id
 WHERE a.id=? AND a.is_active=1 AND t.status='active' AND m.id=? AND m.is_active=1 AND m.role IN('owner','admin') AND m.access_level='full'
 AND (m.account_scope='all' OR EXISTS(SELECT 1 FROM staff_account_scopes x WHERE x.staff_id=m.id AND x.line_account_id=a.id))`;
export function accountAdminFence(db:D1Database,account:string,actor:string){return db.prepare(`SELECT json(CASE WHEN EXISTS(${accountAllowed}) THEN 'true' ELSE 'stripe_test_admin_changed' END)`).bind(account,actor);}
