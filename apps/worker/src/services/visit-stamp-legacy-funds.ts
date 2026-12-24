import type {StampMember} from './visit-stamp-members.js';
export interface StampLegacyFunds {member_id:string;series_id:string;card_id:string;friend_id:string;erased_friend_ids_json:string;balance:number;version:number;reserved:number;available:number;expires_at:string|null;expired:boolean}
export type StampLegacyFundsRow=Omit<StampLegacyFunds,'available'|'expired'>;
/** 期限切れ・読めない期限は 0。引継で確保した分を残高から引いた残りが使える数。 */
export function stampLegacyAvailability<T extends StampLegacyFundsRow>(row:T):T&{available:number;expired:boolean}{
 const expired=row.expires_at!==null&&(!Number.isFinite(Date.parse(row.expires_at))||Date.parse(row.expires_at)<=Date.now());
 return {...row,expired,available:expired?0:Math.max(0,row.balance-row.reserved)};
}
/** 旧カード（残高の決まり）の財布ごとに、残高と引継で確保した分を読む。WHERE は呼ぶ側が足す。 */
export const STAMP_LEGACY_FUNDS_SELECT=`SELECT m.id member_id,m.series_id,c.id card_id,m.friend_id,m.erased_friend_ids_json,w.balance,w.version,w.expires_at,
 COALESCE((SELECT SUM(COALESCE(a.source_delta,a.delta)) FROM visit_stamp_award_operations root JOIN visit_stamp_award_operations family ON family.id=root.id OR family.legacy_transfer_operation_id=root.id
 JOIN visit_stamp_issue_allocations a ON a.operation_id=family.id AND a.legacy_extra_operation_id IS NULL
 WHERE root.program_id=m.program_id AND root.holder_key=m.holder_key AND root.operation_key='@legacy-transfer:'||m.series_id),m.legacy_transfer_balance) reserved
 FROM visit_stamp_series_members m JOIN visit_stamp_cards c ON COALESCE(c.series_id,c.id)=m.series_id AND c.reward_rule='balance'
 JOIN visit_stamp_wallets w ON w.card_id=c.id AND w.friend_id=m.friend_id`;
/** 引継済みの原初分は二度使えない。明示追加の分は旧財布から既に引いている。 */
export async function stampLegacyFunds(db:D1Database,ctx:{member:Pick<StampMember,'program_id'|'holder_key'|'stage'>}):Promise<StampLegacyFunds[]>{
 const rows=(await db.prepare(`${STAMP_LEGACY_FUNDS_SELECT} WHERE m.program_id=? AND m.holder_key=? AND (m.legacy_closed_at IS NOT NULL OR m.stage<?)`)
 .bind(ctx.member.program_id,ctx.member.holder_key,ctx.member.stage).all<StampLegacyFundsRow>()).results;
 return rows.map(stampLegacyAvailability);
}
