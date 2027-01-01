import {STAMP_NOTIFY_KEY} from './visit-stamp-notify-settings.js';
/** 新規の原本と同じbatchで保存する。来店は店と来店キーでまとめ、複数カードも1通にする。 */
export function stampNotifyQueue(db:D1Database,entryId:string,recipientId:string){
 return db.prepare(`INSERT INTO notification_instances(id,line_account_id,audience_type,source_event_type,source_event_id,source_metadata_json,dedupe_key,created_at,updated_at)
 SELECT ?,e.line_account_id,'customer','visit_stamp_award',e.id,
 json_object('recipientId',?,'visitKey',CASE WHEN e.kind='visit' THEN e.visit_key END,'items',json_array(json_object(
 'entryId',e.id,'cardName',c.name,'balance',(SELECT balance FROM visit_stamp_wallets WHERE card_id=e.card_id AND friend_id=e.friend_id)))),
 'visit-stamp-award:'||CASE WHEN e.kind='visit' THEN COALESCE(e.visit_key,e.id) ELSE e.id END,
 strftime('%Y-%m-%dT%H:%M:%fZ','now'),strftime('%Y-%m-%dT%H:%M:%fZ','now')
 FROM visit_stamp_entries e JOIN visit_stamp_cards c ON c.id=e.card_id
 JOIN friends f ON f.id=? AND f.line_account_id=e.line_account_id
 JOIN line_accounts a ON a.id=f.line_account_id AND a.tenant_id=c.tenant_id
 JOIN account_settings s ON s.line_account_id=e.line_account_id AND s.key=?
 WHERE e.id=? AND e.delta>0 AND e.kind IN('visit','manual','paper')
 AND json_extract(s.value,'$.data.enabled')=1
 AND julianday(e.occurred_at)>=julianday(json_extract(s.value,'$.data.enabledAt'))
 ON CONFLICT(line_account_id,dedupe_key) DO UPDATE SET source_metadata_json=json_insert(notification_instances.source_metadata_json,'$.items[#]',CASE WHEN notification_instances.status<>'pending' OR EXISTS(SELECT 1 FROM notification_deliveries d WHERE d.line_account_id=notification_instances.line_account_id AND d.idempotency_key=notification_instances.dedupe_key) THEN json_set(json_extract(excluded.source_metadata_json,'$.items[0]'),'$.suppressedAfterClaim',json('true')) ELSE json_extract(excluded.source_metadata_json,'$.items[0]') END)
 WHERE json_extract(notification_instances.source_metadata_json,'$.recipientId')=json_extract(excluded.source_metadata_json,'$.recipientId')
 AND NOT EXISTS(SELECT 1 FROM json_each(notification_instances.source_metadata_json,'$.items') item WHERE json_extract(item.value,'$.entryId')=excluded.source_event_id)`)
 .bind(crypto.randomUUID(),recipientId,recipientId,STAMP_NOTIFY_KEY,entryId);
}
