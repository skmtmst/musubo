/** 会計・予約監査の保持期限は未決定。自動削除は別PRで承認するまで実行しない。 */
export async function processBookingFinancialRetention(_db:D1Database,_now=new Date()):Promise<{deleted:number;failed:number;disabledReason:string}> {
  return {deleted:0,failed:0,disabledReason:'retention_policy_undecided'};
}
