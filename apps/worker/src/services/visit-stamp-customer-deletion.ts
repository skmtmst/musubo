import {stampCasGuard,type StampMember} from './visit-stamp-members.js';
import {recordStampErasure} from './visit-stamp-erased-friends.js';

/** 別店舗の本人が残る共通カードだけを保全する。氏名・電話・LINE IDでは結び付けない。 */
export const stampRemainingFriendSql=`SELECT other.id FROM friends removed JOIN line_accounts source ON source.id=removed.line_account_id
 JOIN friends other JOIN line_accounts account ON account.id=other.line_account_id
 WHERE removed.id=?1 AND removed.line_account_id=?2 AND other.id<>removed.id AND account.tenant_id=source.tenant_id AND account.tenant_id=?3
 AND NOT EXISTS(SELECT 1 FROM operation_audit d WHERE d.target_kind='customer_deletion' AND d.target_id=other.id AND d.action<>'deleted')
 AND (EXISTS(SELECT 1 FROM visit_stamp_holder_aliases x WHERE x.program_id=?4 AND x.holder_key=?5 AND x.tenant_id=?3 AND x.alias_kind='friend' AND x.alias_id=other.id)
 OR (removed.user_id IS NOT NULL AND other.user_id=removed.user_id AND EXISTS(
 SELECT 1 FROM visit_stamp_series_members m JOIN visit_stamp_cards c ON COALESCE(c.series_id,c.id)=m.series_id AND c.is_current=1
 JOIN visit_stamp_card_accounts ca ON ca.card_id=c.id WHERE m.program_id=?4 AND m.holder_key=?5 AND ca.line_account_id=other.line_account_id)))`;
interface Wallet {rowid:number;card_id:string;series_id:string;friend_id:string;version:number;reward_rule:string}
export async function stampCustomerDeletion(db:D1Database,friendId:string,accountId:string){
 const members=(await db.prepare(`SELECT m.* FROM visit_stamp_series_members m WHERE m.friend_id=? OR EXISTS(
 SELECT 1 FROM visit_stamp_holder_aliases x WHERE x.program_id=m.program_id AND x.holder_key=m.holder_key AND x.alias_kind='friend' AND x.alias_id=?)`).bind(friendId,friendId).all<StampMember>()).results;
 const groups=new Map<string,StampMember[]>();for(const m of members){const key=JSON.stringify([m.program_id,m.holder_key]);groups.set(key,[...groups.get(key)??[],m]);}
 const statements:D1PreparedStatement[]=[],preservedWalletRows=new Set<number>();
 for(const group of groups.values()){
  const first=group[0],args=[friendId,accountId,first.tenant_id,first.program_id,first.holder_key];
  const remaining=await db.prepare(stampRemainingFriendSql+' ORDER BY other.id LIMIT 1').bind(...args).first<{id:string}>();
  // 店舗の所属・本人の付替・他店の削除と競合したら、個人情報を消す取引全体を再試行する。
  statements.push(stampCasGuard(db,remaining?`EXISTS(${stampRemainingFriendSql} AND other.id=?6)`:`NOT EXISTS(${stampRemainingFriendSql})`,remaining?[...args,remaining.id]:args));
  for(const member of group)statements.push(stampCasGuard(db,'EXISTS(SELECT 1 FROM visit_stamp_series_members WHERE id=? AND revision=? AND program_revision=? AND friend_id IS ?)',[member.id,member.revision,member.program_revision,member.friend_id]));
  if(remaining){
   const wallets=(await db.prepare(`SELECT w.rowid,w.card_id,COALESCE(c.series_id,c.id) series_id,w.friend_id,w.version,c.reward_rule FROM visit_stamp_wallets w JOIN visit_stamp_cards c ON c.id=w.card_id
    WHERE w.friend_id=? AND COALESCE(c.series_id,c.id) IN(SELECT series_id FROM visit_stamp_series_members WHERE program_id=? AND holder_key=?)`).bind(friendId,first.program_id,first.holder_key).all<Wallet>()).results;
   const discardedBySeries=new Map<string,string[]>(),transferredCards=new Set<string>();
   for(const w of wallets){
    const remainingWallet=await db.prepare('SELECT rowid,version FROM visit_stamp_wallets WHERE card_id=? AND friend_id=?').bind(w.card_id,remaining.id).first<{rowid:number;version:number}>();
    const sourceExists='EXISTS(SELECT 1 FROM visit_stamp_wallets WHERE rowid=? AND friend_id=? AND version=?)';
    const sourceArgs=[w.rowid,friendId,w.version];
    if(remainingWallet){
     // 残る人の財布はそのまま使い、削除対象の財布は通常の個人情報削除に任せる。
     statements.push(stampCasGuard(db,`${sourceExists} AND EXISTS(SELECT 1 FROM visit_stamp_wallets WHERE card_id=? AND friend_id=? AND rowid=? AND version=?)`,[...sourceArgs,w.card_id,remaining.id,remainingWallet.rowid,remainingWallet.version]));
     discardedBySeries.set(w.series_id,[...discardedBySeries.get(w.series_id)??[],w.card_id]);
     continue;
    }
    statements.push(stampCasGuard(db,`${sourceExists} AND NOT EXISTS(SELECT 1 FROM visit_stamp_wallets WHERE card_id=? AND friend_id=?)`,[...sourceArgs,w.card_id,remaining.id]));
    statements.push(db.prepare('UPDATE visit_stamp_wallets SET friend_id=?,version=version+1 WHERE rowid=?').bind(remaining.id,w.rowid));preservedWalletRows.add(w.rowid);transferredCards.add(w.card_id);
   }
   // まだ受理していない引継は、元の旧財布を破棄するときだけ効果なしで確定する。
   for(const member of group){
    if(member.friend_id!==friendId||!member.legacy_closed_at||member.legacy_transfer_balance<=0)continue;
    const discarded=discardedBySeries.get(member.series_id)??[];
    if(!wallets.some(w=>w.reward_rule==='balance'&&discarded.includes(w.card_id)))continue;
    const key='@legacy-transfer:'+member.series_id;
    const existing=await db.prepare('SELECT 1 FROM visit_stamp_award_operations WHERE program_id=? AND holder_key=? AND operation_key=?').bind(member.program_id,member.holder_key,key).first();
    if(existing)continue;
    const payload=JSON.stringify({count:0,discardedCount:member.legacy_transfer_balance,reason:'削除された旧財布の余りは引き継ぎません',kind:'manual',accountId,visitKey:null,at:null,receipt:false,legacyTransfer:true});
    statements.push(stampCasGuard(db,'NOT EXISTS(SELECT 1 FROM visit_stamp_award_operations WHERE program_id=? AND holder_key=? AND operation_key=?)',[member.program_id,member.holder_key,key]));
    statements.push(db.prepare(`INSERT INTO visit_stamp_award_operations(id,tenant_id,program_id,holder_key,operation_key,payload_hash,payload_json,status,total_delta,applied_delta,legacy_source_member_id,completed_at)
     VALUES(?,?,?,?,?,?,?,'completed',0,0,?,datetime('now'))`).bind(crypto.randomUUID(),member.tenant_id,member.program_id,member.holder_key,key,payload,payload,member.id));
    statements.push(db.prepare('UPDATE visit_stamp_series_members SET legacy_transfer_balance=0 WHERE id=?').bind(member.id));
   }
   statements.push(stampCasGuard(db,`NOT EXISTS(SELECT 1 FROM visit_stamp_holder_aliases WHERE program_id=? AND alias_kind='friend' AND alias_id=? AND holder_key<>?)`,[first.program_id,remaining.id,first.holder_key]));
   statements.push(db.prepare(`INSERT OR IGNORE INTO visit_stamp_holder_aliases(program_id,tenant_id,alias_kind,alias_id,holder_key) VALUES(?,?,'friend',?,?)`).bind(first.program_id,first.tenant_id,remaining.id,first.holder_key));
   // 受理済みの付与がまだ到達していない旧財布も、削除時に引き継げなかった対象として記録する。
   const planned=(await db.prepare(`SELECT DISTINCT c.id FROM visit_stamp_award_operations o,json_each(o.allocation_plan_json,'$.cards') target
    JOIN visit_stamp_cards c ON c.id=target.value WHERE o.program_id=? AND o.holder_key=? AND o.status='pending' AND c.reward_rule='balance' AND c.tenant_id=?`)
    .bind(first.program_id,first.holder_key,first.tenant_id).all<{id:string}>()).results;
   const untransferred=planned.filter(c=>!transferredCards.has(c.id)).map(c=>c.id);
   const erasures=group.map(member=>{
    const json=member.erased_friend_ids_json??'[]',discarded=[...discardedBySeries.get(member.series_id)??[],...(member.id===first.id?untransferred:[])];
    return {id:member.id,json:member.friend_id===friendId||discarded.length||wallets.some(w=>w.series_id===member.series_id)?recordStampErasure(json,friendId,discarded,member.friend_id===friendId):json};
   });
   statements.push(db.prepare(`UPDATE visit_stamp_series_members SET erased_friend_ids_json=(SELECT json_extract(history.value,'$.json') FROM json_each(?) history WHERE json_extract(history.value,'$.id')=visit_stamp_series_members.id),
    friend_id=CASE WHEN friend_id=? THEN ? ELSE friend_id END,revision=revision+1,program_revision=program_revision+1,
    erased_visit_proof=MAX(erased_visit_proof,EXISTS(SELECT 1 FROM visit_stamp_entries e WHERE e.card_id=current_card_id AND e.friend_id=? AND (e.kind='visit' OR e.kind='paper' AND e.delta>0)
    AND NOT EXISTS(SELECT 1 FROM visit_stamp_entries inverse WHERE inverse.original_id=e.id))) WHERE program_id=? AND holder_key=?`).bind(JSON.stringify(erasures),friendId,remaining.id,friendId,first.program_id,first.holder_key));
   statements.push(db.prepare(`DELETE FROM visit_stamp_holder_aliases AS x WHERE x.program_id=? AND x.holder_key=? AND x.alias_kind='user'
    AND NOT EXISTS(SELECT 1 FROM visit_stamp_holder_aliases a JOIN friends f ON f.id=a.alias_id WHERE a.program_id=x.program_id AND a.holder_key=x.holder_key
    AND a.alias_kind='friend' AND f.id<>? AND f.user_id=x.alias_id)`).bind(first.program_id,first.holder_key,friendId));
  }else{
   statements.push(db.prepare(`UPDATE visit_stamp_award_operations SET status='cancelled',completed_at=datetime('now') WHERE program_id=? AND holder_key=? AND status='pending'`).bind(first.program_id,first.holder_key));
   statements.push(db.prepare(`UPDATE visit_stamp_redemptions SET status='cancelled',cancelled_at=datetime('now') WHERE status='offered' AND issued_card_id IN(SELECT i.id FROM visit_stamp_issued_cards i JOIN visit_stamp_series_members m ON m.id=i.member_id WHERE m.program_id=? AND m.holder_key=?)`).bind(first.program_id,first.holder_key));
   statements.push(db.prepare(`UPDATE visit_stamp_issued_cards SET status='revoked',closed_at=COALESCE(closed_at,datetime('now')),revision=revision+1 WHERE member_id IN(SELECT id FROM visit_stamp_series_members WHERE program_id=? AND holder_key=?) AND status NOT IN('expired','revoked')`).bind(first.program_id,first.holder_key));
   statements.push(db.prepare(`UPDATE visit_stamp_series_members SET friend_id=NULL,revision=revision+1,program_revision=program_revision+1 WHERE program_id=? AND holder_key=?`).bind(first.program_id,first.holder_key));
   statements.push(db.prepare('DELETE FROM visit_stamp_holder_aliases WHERE program_id=? AND holder_key=?').bind(first.program_id,first.holder_key));
  }
 }
 return {statements,preservedWalletRows};
}
