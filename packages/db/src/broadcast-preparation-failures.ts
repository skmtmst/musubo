import {jstNow} from './utils.js';

export const RECIPIENT_PREPARATION_FAILURE='recipient_interpolation_unresolved';
/** 外部送信の前に止まった1人を、送達不明へ変えずに残す。 */
export async function recordBroadcastPreparationFailure(db:D1Database,input:{
  broadcastId:string;friendId:string;accountId:string|null;attemptNo:number;lockVersion?:number;
}):Promise<boolean> {
  const now=jstNow();
  const result=await db.prepare(`INSERT INTO broadcast_send_claims
    (broadcast_id,friend_id,line_account_id,attempt_no,state,dispatched_at,settled_at,error_code,created_at,updated_at)
    SELECT ?,?,?,?,'failed',NULL,?,?,?,? WHERE EXISTS(
      SELECT 1 FROM broadcasts b JOIN friends f ON f.id=?
      WHERE b.id=? AND b.status='sending' AND b.stopped_at IS NULL AND b.send_attempt_no=? AND (? IS NULL OR (b.lock_version=? AND b.batch_offset=-1)))
    ON CONFLICT(broadcast_id,friend_id) DO UPDATE SET state='failed',attempt_no=excluded.attempt_no,
      settled_at=excluded.settled_at,error_code=excluded.error_code,updated_at=excluded.updated_at
    WHERE broadcast_send_claims.dispatched_at IS NULL
      AND broadcast_send_claims.state IN ('claimed','failed') AND broadcast_send_claims.attempt_no<=excluded.attempt_no`)
    .bind(input.broadcastId,input.friendId,input.accountId,input.attemptNo,now,RECIPIENT_PREPARATION_FAILURE,now,now,
      input.friendId,input.broadcastId,input.attemptNo,input.lockVersion??null,input.lockVersion??null).run();
  return (result.meta.changes??0)>0;
}
/** 同じ送信試行で繰り返さず、修正後の明示的な再送は既存の試行更新に従う。 */
export async function getBroadcastPreparationFailureIds(db:D1Database,broadcastId:string,attemptNo:number):Promise<string[]> {
  return (await db.prepare('SELECT friend_id FROM broadcast_send_claims WHERE broadcast_id=? AND attempt_no=? AND state=\'failed\' AND dispatched_at IS NULL AND error_code=?')
    .bind(broadcastId,attemptNo,RECIPIENT_PREPARATION_FAILURE).all<{friend_id:string}>()).results.map(row=>row.friend_id);
}
