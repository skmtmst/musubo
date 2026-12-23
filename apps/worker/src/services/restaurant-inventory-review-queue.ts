/** 設定保存と同じbatchで、成功した店だけを再照合へ渡す。 */
export function inventoryReviewStatement(db:D1Database,storeId:string,cause:string,changedOnly=true) {
 return db.prepare(`INSERT INTO rt_inventory_rule_queue(store_id,cause) SELECT ?,? WHERE ?=0 OR changes()=1
 ON CONFLICT(store_id) DO UPDATE SET generation=generation+1,cause=excluded.cause,updated_at=datetime('now')`).bind(storeId,cause,Number(changedOnly));
}

/** 同じ営業時間の定期取得では積まない。写しの保存より前に同じbatchで実行する。 */
export function googleHoursReviewStatement(db:D1Database,storeId:string,connectionId:string,location:string,document:string) {
 const fields=['regularHours','regularHoursKnown','specialHours','openStatus','name'];
 const same=fields.map(key=>`json_extract(profile_json,'$.profile.${key}') IS json_extract(?,'$.profile.${key}')`).join(' AND ');
 return db.prepare(`INSERT INTO rt_inventory_rule_queue(store_id,cause) SELECT ?,'google_hours_saved' WHERE NOT EXISTS(
 SELECT 1 FROM rt_google_profiles WHERE store_id=? AND connection_id=? AND location_name=? AND ${same})
 ON CONFLICT(store_id) DO UPDATE SET generation=generation+1,cause=excluded.cause,updated_at=datetime('now')`)
 .bind(storeId,storeId,connectionId,location,...fields.map(()=>document));
}

/** 口コミの定期取得など、接続状態が同じ更新では再照合しない。更新の前に置く。 */
export function googleConnectionReviewStatement(db:D1Database,storeId:string,connectionId:string,status:string){
 return db.prepare(`INSERT INTO rt_inventory_rule_queue(store_id,cause) SELECT ?,'google_connection_changed'
 WHERE EXISTS(SELECT 1 FROM rt_google_connections WHERE id=? AND store_id=? AND status IS NOT ?)
 ON CONFLICT(store_id) DO UPDATE SET generation=generation+1,cause=excluded.cause,updated_at=datetime('now')`).bind(storeId,connectionId,storeId,status);
}
