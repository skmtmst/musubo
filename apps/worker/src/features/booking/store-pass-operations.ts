import { GapError } from '../../services/gap-common.js';
export interface StorePassOperationInput {account:string;store:string;friend:string;entitlement:string;actor:string;operator:string;key:string;original:string|null}
export async function operateStorePass(db:D1Database,b:StorePassOperationInput){
 const request=JSON.stringify({store:b.store,friend:b.friend,entitlement:b.entitlement,original:b.original});
 const read=()=>db.prepare('SELECT * FROM booking_store_pass_operations WHERE line_account_id=? AND request_key=?').bind(b.account,b.key).first<Record<string,unknown>>();
 const replay=await read();
 if(replay){if(replay.request_json!==request)throw new GapError('idempotency_conflict',409);return {operation:replay,replayed:true};}
 const id=crypto.randomUUID(),now=new Date().toISOString(),action=b.original?'reverse':'consume',delta=b.original?1:-1;
 try {
 await db.prepare(`INSERT INTO booking_store_pass_operations(id,line_account_id,store_id,friend_id,friend_id_history,entitlement_id,action,original_id,actor_id,operator_staff_id,request_key,request_json,remaining_before,remaining_after,created_at)
 SELECT ?,?,?,?,?,?,?,?,?,?,?,?,remaining,remaining+?,? FROM booking_entitlements
 WHERE id=? AND line_account_id=? AND friend_id=? AND issuing_store_id=?
 AND NOT EXISTS(SELECT 1 FROM booking_store_pass_operations WHERE line_account_id=? AND request_key=?)`)
 .bind(id,b.account,b.store,b.friend,b.friend,b.entitlement,action,b.original,b.actor,b.operator,b.key,request,delta,now,b.entitlement,b.account,b.friend,b.store,b.account,b.key).run();
 }catch(error){
 // 制約で拒否された操作だけ業務エラーにする。通信・DB故障は共通の障害報告へ渡す。
 if(error instanceof Error&&error.message.includes('store_pass_restore_limit'))throw new GapError('store_pass_restore_limit',409);
 if(error instanceof Error&&/store_pass_unavailable|UNIQUE constraint failed: booking_store_pass_operations.original_id/.test(error.message))throw new GapError('store_pass_unavailable',409);
 throw error;
 }
 const saved=await read();if(!saved)throw new GapError('store_pass_unavailable',409);
 if(saved.request_json!==request)throw new GapError('idempotency_conflict',409);
 return {operation:saved,replayed:saved.id!==id};
}
