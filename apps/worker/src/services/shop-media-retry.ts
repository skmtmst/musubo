import {assertShopMediaCoverage} from './shop-media-coverage.js';
/** 破壊後の再開はfenceを外さず、同じキーを最後まで処理する。 */
export async function retryShopMediaCleanup(db:D1Database,id:string,accountId:string){
 await assertShopMediaCoverage(db);
 const row=await db.prepare(`UPDATE shop_media_cleanup_jobs SET state=CASE WHEN destructive_started=1 THEN 'deleting' ELSE 'pending' END,
 failure_count=0,next_attempt_at=?,lease_token=NULL,lease_expires_at=NULL,last_error=NULL,
 scan_json=CASE WHEN destructive_started=1 THEN scan_json ELSE NULL END
 WHERE id=? AND line_account_id=? AND state='manual' RETURNING id`).bind(new Date().toISOString(),id,accountId).first();
 return !!row;
}
