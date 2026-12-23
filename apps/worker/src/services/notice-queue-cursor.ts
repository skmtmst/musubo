type NoticeQueueKind='inventory'|'direct'|'waitlist_people'|'waitlist_seats';
export interface NoticeQueueScope {accountId:string|null;scopeId:string}
/** 通知の本文・宛先は持たず、各店を最後に回収した順番だけを既存の設定領域へ持つ。 */
export function noticeQueueJoinSql(kind:NoticeQueueKind,accountSql:string,scopeSql:string){
 return `LEFT JOIN account_settings queue_cursor ON queue_cursor.line_account_id=${accountSql} AND queue_cursor.key='queue.notice.${kind}.'||${scopeSql}`;
}
export function noticeQueueOrderSql(partitionSql:string,progressSql:string,idSql:string,scoped=false){
 const cursor=scoped?'CAST(0 AS INTEGER)':'COALESCE(CAST(queue_cursor.value AS INTEGER),0)';
 return `ORDER BY ROW_NUMBER() OVER(PARTITION BY ${partitionSql} ORDER BY ${progressSql},${idSql}),${cursor},${progressSql},${partitionSql},${idSql}`;
}
export async function noteNoticeQueueScopes(db:D1Database,kind:NoticeQueueKind,scopes:NoticeQueueScope[]){
 const rows=[...new Map(scopes.filter(r=>r.accountId&&r.scopeId).map(r=>[JSON.stringify([r.accountId,r.scopeId]),{id:crypto.randomUUID(),account:r.accountId,key:`queue.notice.${kind}.${r.scopeId}`}])).values()];
 if(!rows.length)return;
 await db.prepare(`INSERT INTO account_settings(id,line_account_id,key,value,created_at,updated_at)
 SELECT json_extract(value,'$.id'),json_extract(value,'$.account'),json_extract(value,'$.key'),?,datetime('now'),datetime('now') FROM json_each(?) WHERE 1
 ON CONFLICT(line_account_id,key) DO UPDATE SET value=CAST(MAX(CAST(account_settings.value AS INTEGER),CAST(excluded.value AS INTEGER)) AS TEXT),updated_at=excluded.updated_at`).bind(String(Date.now()),JSON.stringify(rows)).run();
}
