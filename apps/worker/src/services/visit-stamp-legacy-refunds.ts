import type {VisitStampEntry,VisitStampLegacyRefund,VisitStampSettings} from '@line-crm/shared';
import {sqlIdSet} from '@line-crm/db/id-queries';
import {erasedStampFriendMatches,stampCorrectionAllowedSql} from './visit-stamp-erased-friends.js';
import {STAMP_LEGACY_FUNDS_SELECT,stampLegacyAvailability,type StampLegacyFundsRow} from './visit-stamp-legacy-funds.js';

type RefundRow=StampLegacyFundsRow&{entry_id:string;delta:number;settings_json:string;closed:number;moved:number;rooted:number;pending_operation_id:string|null};

/**
 * 店の記録一覧で、旧特典の使用取消で返った行に legacyRefund を付ける。1ページにつき問い合わせは1回、候補のIDは1変数（json_each）で渡す。
 * 使う口・移す口が断る行（旧カードが終わっていない・停止中・別の店・削除済みの方・期限内で残り0）には付けない。期限切れは 0 で付ける。
 * この返却の移動が受け付け中なら、その操作の番号を付ける（残りが0でも付ける。画面は別の端末・再読み込みでも［続ける］を出す）。
 */
export async function withLegacyRefunds(db:D1Database,accountId:string,items:VisitStampEntry[]):Promise<VisitStampEntry[]>{
 const ids=items.filter(e=>e.kind==='reverse'&&e.delta>0).map(e=>e.id);
 if(!ids.length)return items;
 const rows=(await db.prepare(`WITH funds AS (${STAMP_LEGACY_FUNDS_SELECT}
  WHERE m.legacy_closed_at IS NOT NULL OR EXISTS(SELECT 1 FROM visit_stamp_series_members later WHERE later.program_id=m.program_id AND later.holder_key=m.holder_key AND later.stage>m.stage))
 SELECT e.id entry_id,e.delta,funds.*,lc.settings_json,
  (SELECT legacy_closed_at IS NOT NULL FROM visit_stamp_series_members WHERE id=funds.member_id) closed,
  EXISTS(SELECT 1 FROM visit_stamp_award_operations o WHERE o.legacy_refund_entry_id=e.id) moved,
  (SELECT o.id FROM visit_stamp_award_operations o WHERE o.legacy_refund_entry_id=e.id AND o.status='pending') pending_operation_id,
  EXISTS(SELECT 1 FROM visit_stamp_series_members mm JOIN visit_stamp_award_operations root ON root.program_id=mm.program_id AND root.holder_key=mm.holder_key
   AND root.operation_key='@legacy-transfer:'||mm.series_id AND root.status='completed' WHERE mm.id=funds.member_id) rooted
 FROM visit_stamp_entries e
 JOIN visit_stamp_entries original ON original.id=e.original_id AND original.kind='redeem'
 JOIN visit_stamp_redemptions r ON original.idempotency_key='redeem:'||r.id AND original.card_id=r.card_id AND original.friend_id=r.friend_id AND r.issued_card_id IS NULL AND r.status='cancelled'
 JOIN visit_stamp_cards lc ON lc.id=e.card_id AND lc.reward_rule='balance'
 JOIN funds ON funds.card_id=lc.id AND (funds.friend_id=e.friend_id OR ${erasedStampFriendMatches('funds.erased_friend_ids_json','e.friend_id','e.card_id','any')})
 WHERE e.id IN (${sqlIdSet(ids).sql}) AND e.kind='reverse' AND e.delta>0 AND e.line_account_id=?
  AND EXISTS(SELECT 1 FROM visit_stamp_cards live JOIN visit_stamp_card_accounts la ON la.card_id=live.id
   WHERE COALESCE(live.series_id,live.id)=COALESCE(lc.series_id,lc.id) AND live.is_current=1 AND live.active=1 AND la.line_account_id=?)
  AND ${stampCorrectionAllowedSql('e.card_id','e.friend_id')} AND ${stampCorrectionAllowedSql('e.card_id','original.friend_id')}`)
  .bind(...sqlIdSet(ids).binds,accountId,accountId).all<RefundRow>()).results;
 const refunds=new Map<string,VisitStampLegacyRefund>();
 for(const row of rows){
  const {available,expired,expires_at}=stampLegacyAvailability(row);if(available<1&&!expired&&!row.pending_operation_id)continue;
  // 返却ごとに足さない。旧カードで共有する残りと、この返却で移せる上限を分けて返す。期限切れは理由が分かるよう印を残す（残りが 0 なので上限も 0）。
  const transferable=row.moved||!row.rooted||!row.closed?0:Math.min(row.delta,available);
  const rewards=(JSON.parse(row.settings_json) as VisitStampSettings).rewards.map(({id,name,stamps})=>({id,name,stamps}));
  refunds.set(row.entry_id,{cardId:row.card_id,available,transferable,expiresAt:expires_at,expired,rewards,pendingOperationId:row.pending_operation_id??null});
 }
 return items.map(e=>refunds.has(e.id)?{...e,legacyRefund:refunds.get(e.id)!}:e);
}
