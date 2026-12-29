import {StampError,stampId} from './visit-stamp-rules.js';
import {latestStampCard,stampProgramCards,stampSeriesId,type CardRow} from './visit-stamp-definition-read.js';
export interface StampMember {
 id:string;tenant_id:string;series_id:string;program_id:string;holder_key:string;friend_id:string|null;current_card_id:string;current_issue_id:string|null;
 erased_friend_ids_json?:string;erased_visit_proof?:number;stage:number;revision:number;program_revision:number;receipt_initialized:number;completed_goals:number;legacy_closed_at:string|null;legacy_goal_baseline:number|null;legacy_transfer_balance:number;legacy_adjustment_delta:number;
}
export const stampMemberId=(seriesId:string,holderKey:string)=>`member:${seriesId}:${holderKey}`;
export function stampCasGuard(db:D1Database,condition:string,args:unknown[]=[]){
 return db.prepare(`SELECT json(CASE WHEN (${condition}) THEN '{}' ELSE 'STAMP_STATE_CHANGED' END)`).bind(...args);
}
export async function stampFriend(db:D1Database,cardId:string,friendId:string,accountId:string){
 const live=await latestStampCard(db,cardId);
 const row=await db.prepare(`SELECT f.id FROM friends f JOIN line_accounts a ON a.id=f.line_account_id
 JOIN visit_stamp_card_accounts ca ON ca.line_account_id=a.id WHERE ca.card_id=? AND f.id=? AND a.id=? AND a.tenant_id=?`).bind(live.id,friendId,accountId,live.tenant_id).first();
 if(!row)throw new StampError('カードとお客さまの店舗が一致しません',403);
}
export async function canonicalStampFriend(db:D1Database,cardId:string,friendId:string):Promise<string>{
 const f=await db.prepare('SELECT user_id FROM friends WHERE id=?').bind(friendId).first<{user_id:string|null}>();if(!f?.user_id)return friendId;
 const existing=await db.prepare(`SELECT w.friend_id FROM visit_stamp_wallets w JOIN friends f ON f.id=w.friend_id JOIN line_accounts owner ON owner.id=f.line_account_id JOIN visit_stamp_cards c ON c.id=w.card_id WHERE w.card_id=? AND f.user_id=? AND owner.tenant_id=c.tenant_id ORDER BY w.friend_id LIMIT 1`).bind(cardId,f.user_id).first<{friend_id:string}>();if(existing)return existing.friend_id;
 const first=await db.prepare(`SELECT f.id FROM friends f JOIN visit_stamp_card_accounts a ON a.line_account_id=f.line_account_id JOIN line_accounts owner ON owner.id=f.line_account_id JOIN visit_stamp_cards c ON c.id=a.card_id WHERE a.card_id=? AND f.user_id=? AND owner.tenant_id=c.tenant_id ORDER BY f.id LIMIT 1`).bind(cardId,f.user_id).first<{id:string}>();return first?.id??friendId;
}
/** 同じ本人の別名だけを、同一法人のプログラム内で解決する。別々の発行済み状態は合算しない。 */
export interface StampHolderIdentity {requestedSeriesId:string;programId:string;holderKey:string;tenantId:string;friendId:string;accountId:string;userId:string|null;cards:CardRow[]}
export function resolveStampHolder(db:D1Database,cardId:string,friendId:string,accountId:string,mode:'read'):Promise<StampHolderIdentity|null>;
export function resolveStampHolder(db:D1Database,cardId:string,friendId:string,accountId:string,mode?:'create'):Promise<StampHolderIdentity>;
export async function resolveStampHolder(db:D1Database,cardId:string,friendId:string,accountId:string,mode:'read'|'create'='create'):Promise<StampHolderIdentity|null>{
 stampId(friendId);await stampFriend(db,cardId,friendId,accountId);
 const live=await latestStampCard(db,cardId),friend=await db.prepare('SELECT user_id FROM friends WHERE id=? AND line_account_id=?').bind(friendId,accountId).first<{user_id:string|null}>();
 if(!friend)throw new StampError('お客さまの店舗を確認してください',403);
 const connected=(await db.prepare(`SELECT DISTINCT m.program_id FROM visit_stamp_series_members m LEFT JOIN friends owner ON owner.id=m.friend_id
 LEFT JOIN line_accounts account ON account.id=owner.line_account_id WHERE m.series_id=? AND m.tenant_id=? AND
 ((account.tenant_id=? AND (owner.id=? OR (? IS NOT NULL AND owner.user_id=?))) OR EXISTS(SELECT 1 FROM visit_stamp_holder_aliases alias
 WHERE alias.program_id=m.program_id AND alias.holder_key=m.holder_key AND alias.tenant_id=m.tenant_id
 AND ((alias.alias_kind='friend' AND alias.alias_id=?) OR (alias.alias_kind='user' AND alias.alias_id=?))))`)
 .bind(stampSeriesId(live),live.tenant_id,live.tenant_id,friendId,friend.user_id,friend.user_id,friendId,friend.user_id).all<{program_id:string}>()).results;
 if(connected.length>1)throw new StampError('発行済みカードの統合を管理者が確認してください',409);
 // 発行版と系列が同じ現行カードを指す時は、本人・店舗を照合した読取と同じ鍵を使う。別の系列への接続はそのまま辿る。
 const connectedProgramId=connected[0]?.program_id;
 const programCardId=!connectedProgramId||connectedProgramId===stampSeriesId(live)?cardId:connectedProgramId;
 const cards=await stampProgramCards(db,programCardId),programId=connectedProgramId??stampSeriesId(cards[0]);
 const aliases=(await db.prepare(`SELECT DISTINCT x.holder_key FROM visit_stamp_holder_aliases x WHERE x.program_id=? AND x.tenant_id=? AND
 ((x.alias_kind='friend' AND x.alias_id=?) OR (x.alias_kind='user' AND x.alias_id=?) OR
 (x.alias_kind='friend' AND EXISTS(SELECT 1 FROM friends other JOIN line_accounts a ON a.id=other.line_account_id WHERE other.id=x.alias_id AND other.user_id=? AND a.tenant_id=?)))`)
 .bind(programId,live.tenant_id,friendId,friend.user_id,friend.user_id,live.tenant_id).all<{holder_key:string}>()).results;
 if(aliases.length>1)throw new StampError('発行済みカードの統合を管理者が確認してください',409);
 if(mode==='read')return aliases[0]?{requestedSeriesId:stampSeriesId(live),programId,holderKey:aliases[0].holder_key,tenantId:live.tenant_id,friendId,accountId,userId:friend.user_id,cards}:null;
 const key=aliases[0]?.holder_key??crypto.randomUUID();
 const batch:D1PreparedStatement[]=[stampCasGuard(db,'EXISTS(SELECT 1 FROM friends WHERE id=? AND line_account_id=? AND user_id IS ?)',[friendId,accountId,friend.user_id])];
 if(friend.user_id)batch.push(db.prepare(`INSERT OR IGNORE INTO visit_stamp_holder_aliases(program_id,tenant_id,alias_kind,alias_id,holder_key) VALUES(?,?,'user',?,?)`).bind(programId,live.tenant_id,friend.user_id,key));
 batch.push(db.prepare(`INSERT OR IGNORE INTO visit_stamp_holder_aliases(program_id,tenant_id,alias_kind,alias_id,holder_key)
 VALUES(?,?,'friend',?,COALESCE((SELECT holder_key FROM visit_stamp_holder_aliases WHERE program_id=? AND alias_kind='user' AND alias_id=?),?))`)
 .bind(programId,live.tenant_id,friendId,programId,friend.user_id,key));
 await db.batch(batch);
 const stored=await db.prepare(`SELECT holder_key FROM visit_stamp_holder_aliases WHERE program_id=? AND alias_kind='friend' AND alias_id=?`).bind(programId,friendId).first<{holder_key:string}>();
 if(!stored)throw new StampError('カードが更新されました。読み直してください',409);
 if(friend.user_id){const user=await db.prepare("SELECT holder_key FROM visit_stamp_holder_aliases WHERE program_id=? AND alias_kind='user' AND alias_id=?").bind(programId,friend.user_id).first<{holder_key:string}>();if(user?.holder_key!==stored.holder_key)throw new StampError('発行済みカードの統合を管理者が確認してください',409);}
 return {requestedSeriesId:stampSeriesId(live),programId,holderKey:stored.holder_key,tenantId:live.tenant_id,friendId,accountId,userId:friend.user_id,cards};
}
/** 保存と同じ取引で旧財布の境界を固定する。後日の取消で保存時の回数を推測し直さない。 */
export function freezeLegacyStampMembers(db:D1Database,old:CardRow,programId:string,newEditionId:string,token:string,stage=0):D1PreparedStatement[]{
 const series=stampSeriesId(old),guard=`EXISTS(SELECT 1 FROM visit_stamp_cards WHERE id=? AND write_token=?)`;
 const args=[newEditionId,token],unowned=`NOT EXISTS(SELECT 1 FROM visit_stamp_series_members own JOIN visit_stamp_cards source ON source.id=w.card_id WHERE own.series_id=COALESCE(source.series_id,source.id) AND own.friend_id=w.friend_id)`,goal=Math.max(...JSON.parse(old.settings_json).rewards.map((r:{stamps:number})=>r.stamps));
 return [
  stampCasGuard(db,`NOT EXISTS(SELECT f.user_id FROM visit_stamp_wallets w JOIN friends f ON f.id=w.friend_id JOIN line_accounts a ON a.id=f.line_account_id
   WHERE w.card_id=? AND f.user_id IS NOT NULL AND a.tenant_id=? GROUP BY f.user_id HAVING COUNT(*)>1)`,[old.id,old.tenant_id]),
  db.prepare(`INSERT INTO visit_stamp_holder_aliases(program_id,tenant_id,alias_kind,alias_id,holder_key)
    SELECT ?,?,'user',f.user_id,COALESCE((SELECT MIN(x.holder_key) FROM visit_stamp_holder_aliases x JOIN friends shared ON shared.id=x.alias_id AND x.alias_kind='friend' WHERE x.program_id=? AND shared.user_id=f.user_id),lower(hex(randomblob(16))))
    FROM visit_stamp_wallets w JOIN friends f ON f.id=w.friend_id JOIN line_accounts owner ON owner.id=f.line_account_id WHERE w.card_id=? AND owner.tenant_id=? AND f.user_id IS NOT NULL AND ${unowned} AND ${guard} GROUP BY f.user_id
    ON CONFLICT(program_id,alias_kind,alias_id) DO NOTHING`).bind(programId,old.tenant_id,programId,old.id,old.tenant_id,...args),
  db.prepare(`INSERT INTO visit_stamp_holder_aliases(program_id,tenant_id,alias_kind,alias_id,holder_key)
    SELECT ?,?,'friend',f.id,COALESCE((SELECT holder_key FROM visit_stamp_holder_aliases WHERE program_id=? AND alias_kind='user' AND alias_id=f.user_id),lower(hex(randomblob(16))))
    FROM visit_stamp_wallets w JOIN friends f ON f.id=w.friend_id JOIN line_accounts owner ON owner.id=f.line_account_id WHERE w.card_id=? AND owner.tenant_id=? AND ${unowned} AND ${guard}
    ON CONFLICT(program_id,alias_kind,alias_id) DO NOTHING`).bind(programId,old.tenant_id,programId,old.id,old.tenant_id,...args),
  db.prepare(`INSERT INTO visit_stamp_series_members(id,tenant_id,series_id,program_id,holder_key,friend_id,current_card_id,stage,receipt_initialized,completed_goals,legacy_goal_baseline)
    WITH canonical AS(SELECT x.holder_key,MIN(w.friend_id) friend_id FROM visit_stamp_wallets w
      JOIN visit_stamp_holder_aliases x ON x.program_id=? AND x.alias_kind='friend' AND x.alias_id=w.friend_id
      WHERE w.card_id=? AND ${unowned} GROUP BY x.holder_key)
    SELECT 'member:'||?||':'||h.holder_key,?,?,?,h.holder_key,h.friend_id,?,?,1,
      (SELECT COUNT(*) FROM visit_stamp_redemptions r WHERE r.card_id=? AND r.friend_id=h.friend_id AND r.status='used' AND r.stamps>=?),
      (SELECT COUNT(*) FROM visit_stamp_redemptions r WHERE r.card_id=? AND r.friend_id=h.friend_id AND r.status='used' AND r.stamps>=?)
    FROM canonical h WHERE ${guard}
    ON CONFLICT(series_id,holder_key) DO UPDATE SET stage=MAX(visit_stamp_series_members.stage,excluded.stage),completed_goals=excluded.completed_goals,legacy_goal_baseline=excluded.legacy_goal_baseline,receipt_initialized=1
    WHERE visit_stamp_series_members.current_issue_id IS NULL AND visit_stamp_series_members.legacy_closed_at IS NULL`).bind(programId,old.id,series,old.tenant_id,series,programId,old.id,stage,old.id,goal,old.id,goal,...args),
  db.prepare(`UPDATE visit_stamp_series_members SET legacy_goal_baseline=COALESCE(legacy_goal_baseline,completed_goals),receipt_initialized=1,revision=revision+1
   WHERE series_id=? AND current_card_id=? AND current_issue_id IS NULL AND legacy_closed_at IS NULL AND ${guard}`).bind(series,old.id,...args),
 ];
}
/** 競合だけを再読込の409にする。SQLの誤りやDB障害は隠さない。 */
export async function stampWriteBatch(db:D1Database,statements:D1PreparedStatement[]){
 try{return await db.batch(statements);}catch(error){
  if(/STAMP_STATE_CHANGED|malformed JSON|CHECK constraint failed: program_revision|UNIQUE constraint failed: visit_stamp_(award_operations|issued_cards|redemptions|issue_allocations|series_members)/.test(String(error)))throw new StampError('カードが更新されました。同じ依頼で読み直してください',409);
  throw error;
 }
}
/** 呼出中に会員の方式が切り替わった場合は、旧経路で書かず同じ依頼を新経路へ再送する。識別子は実装内の定数だけ。 */
export function unmanagedStampWalletSql(cardColumn:string,friendColumn:string){
 return `NOT EXISTS(SELECT 1 FROM visit_stamp_series_members managed WHERE managed.series_id=COALESCE((SELECT series_id FROM visit_stamp_cards WHERE id=${cardColumn}),${cardColumn}) AND managed.friend_id=${friendColumn})`;
}
