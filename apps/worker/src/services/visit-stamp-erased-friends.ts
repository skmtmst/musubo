import {StampError} from './visit-stamp-rules.js';

interface ErasedStampFriend {
 friendId:string;
 discardedCardIds:string[];
}

/** 旧財布を付け替えなかったカードを、旧台帳の訂正対象から外す。 */
export function recordStampErasure(json:string,friendId:string,discardedCardIds:string[],carryForward:boolean):string{
 const previous=JSON.parse(json) as Array<string|ErasedStampFriend>;
 const records=new Map<string,Set<string>>();
 for(const entry of previous){
  const id=typeof entry==='string'?entry:entry.friendId;
  const cards=typeof entry==='string'?[]:entry.discardedCardIds;
  records.set(id,new Set([...records.get(id)??[],...cards,...(carryForward?discardedCardIds:[])]));
 }
 records.set(friendId,new Set([...records.get(friendId)??[],...discardedCardIds]));
 return JSON.stringify([...records].map(([id,cards])=>({friendId:id,discardedCardIds:[...cards]})));
}

/** 文字列配列の旧形式も、付け替えを許す監査IDとして読める。 */
export function erasedStampFriendIdSql(alias:string){
 return `CASE ${alias}.type WHEN 'text' THEN ${alias}.value WHEN 'object' THEN json_extract(${alias}.value,'$.friendId') END`;
}
export function erasedStampFriendMatches(json:string,friend:string,card:string,mode:'linked'|'discarded'|'any'='linked'){
 const discarded=`CASE WHEN erased.type='object' THEN EXISTS(SELECT 1 FROM json_each(erased.value,'$.discardedCardIds') blocked WHERE blocked.value=${card}) ELSE 0 END`;
 const condition=mode==='any'?'':` AND ${mode==='linked'?'NOT ':''}(${discarded})`;
 return `EXISTS(SELECT 1 FROM json_each(${json}) erased WHERE ${erasedStampFriendIdSql('erased')}=${friend}${condition})`;
}
export function stampCorrectionAllowed(source:{card_id:string;friend_id:string}){
 return {sql:stampCorrectionAllowedSql('?','?'),args:[source.card_id,source.friend_id]};
}
/** card・friend は SQL の式（列名や ?）。一覧の行ごとに同じ判定を1回の問い合わせで使う。 */
export function stampCorrectionAllowedSql(card:string,friend:string){
 return `NOT EXISTS(SELECT 1 FROM visit_stamp_series_members m JOIN visit_stamp_cards c ON c.tenant_id=m.tenant_id
 WHERE c.id=${card} AND ${erasedStampFriendMatches('m.erased_friend_ids_json',friend,'c.id','discarded')})`;
}
export async function assertStampCorrectionAllowed(db:D1Database,source:{card_id:string;friend_id:string}){
 const allowed=stampCorrectionAllowed(source);
 if(!await db.prepare(`SELECT 1 WHERE ${allowed.sql}`).bind(...allowed.args).first())throw new StampError('個人情報を削除した方の押印のため、取り消せません',409);
}

/** まだ発行されていない種類も、受理元のプログラムに削除記録を残す。 */
export function discardedStampWalletSql(program:string,holder:string,card:string,friend:string){
 return `EXISTS(SELECT 1 FROM visit_stamp_series_members erasure_member WHERE erasure_member.program_id=${program} AND erasure_member.holder_key=${holder}
 AND ${erasedStampFriendMatches('erasure_member.erased_friend_ids_json',friend,card,'discarded')})`;
}
/** 受理済みの操作でも、元の財布を削除済みなら別の財布へ効果を移さない。 */
export function legacyWalletUnavailableSql(member:string,card:string,friend:string,allowUnissued=false){
 const discarded=discardedStampWalletSql(member+'.program_id',member+'.holder_key',card,friend);
 const missingWallet=`NOT EXISTS(SELECT 1 FROM visit_stamp_wallets target_wallet WHERE target_wallet.card_id=${card} AND target_wallet.friend_id=${member}.friend_id)`;
 const sourceDeleted=`NOT EXISTS(SELECT 1 FROM friends source_friend WHERE source_friend.id=${friend})`;
 const notTransferred=`NOT EXISTS(SELECT 1 FROM visit_stamp_series_members transfer_member JOIN visit_stamp_cards transfer_card ON COALESCE(transfer_card.series_id,transfer_card.id)=transfer_member.series_id
 WHERE transfer_member.program_id=${member}.program_id AND transfer_member.holder_key=${member}.holder_key AND transfer_card.id=${card}
 AND ${erasedStampFriendMatches('transfer_member.erased_friend_ids_json',friend,card)})`;
 // 新規の付与は本人が残っていれば財布を作れる。削除後は実際に付け替えた財布だけを使う。
 return allowUnissued?`(${discarded} OR CASE WHEN ${sourceDeleted} THEN (${missingWallet} OR ${notTransferred}) ELSE 0 END)`:
  `(${discarded} OR ${missingWallet} OR CASE WHEN ${sourceDeleted} THEN ${notTransferred} ELSE 0 END)`;
}
