/** 本人の本文と、複数人を含み得る中継の送信待ちを区別する。 */
function personal(column: string): string {
  return `EXISTS (SELECT 1 FROM json_tree(CASE WHEN json_valid(${column}) THEN ${column} ELSE '{}' END) person
    WHERE person.type='text' AND (person.atom=?1 OR (?2<>'' AND person.atom=?2)))`;
}
function webhookPersonal(raw: string): string {
  const column = `CASE WHEN json_valid(${raw}) THEN ${raw} ELSE '{}' END`;
  return `${personal(column)} AND (
    COALESCE(json_extract(${column},'$.data.friendId'),'') IN ('',?1)
    OR event_type LIKE 'incoming_webhook.%'
    OR json_extract(${column},'$.type') LIKE 'incoming_webhook.%'
    OR json_extract(${column},'$.data.event.type') LIKE 'incoming_webhook.%'
    OR (event_type='automation.send_webhook' AND json_type(${column},'$.data.event.type') IS NULL))`;
}
function single(raw: string): string {
  const column = `CASE WHEN json_valid(${raw}) THEN ${raw} ELSE '{}' END`;
  return `COALESCE(json_extract(${column},'$.data.friendId'),'')=?1
    AND COALESCE(json_extract(${column},'$.type'),'') NOT LIKE 'incoming_webhook.%'
    AND COALESCE(json_extract(${column},'$.data.event.type'),'') NOT LIKE 'incoming_webhook.%'
    AND event_type NOT LIKE 'incoming_webhook.%'
    AND (event_type<>'automation.send_webhook' OR COALESCE(json_type(${column},'$.data.event.type'),'')='text')`;
}
export function unclassifiedCustomerChecks(scopeJson: string): string[] {
  const scope = `line_account_id IN (SELECT value FROM json_each(${scopeJson}))`;
  return [
    `SELECT 1 FROM outgoing_webhook_deliveries WHERE ${scope} AND ${webhookPersonal('body_json')}
      AND ((status='sending' AND (COALESCE(julianday(lease_until),julianday(updated_at,'+5 minutes'),julianday('now','+5 minutes'))>julianday('now')))
        OR (NOT (${single('body_json')}) AND status IN ('pending','retry_wait','sending')
          AND (julianday(queued_at) IS NULL OR julianday(queued_at)>julianday('now','-24 hours'))))`,
    `SELECT 1 FROM webhook_interaction_logs WHERE ${scope} AND ${webhookPersonal('request_body_json')}
      AND status='pending'
      AND (julianday(started_at) IS NULL OR julianday(started_at)>julianday('now','-24 hours'))`,
  ];
}
export function customerWebhookRedactions(scopeJson: string): string[] {
  const scope = `line_account_id IN (SELECT value FROM json_each(${scopeJson}))`;
  return [
    `UPDATE outgoing_webhook_deliveries SET body_json='{"redacted":true}',
      status=CASE WHEN status IN ('pending','retry_wait','sending') THEN 'failed' ELSE status END,
      error_code=CASE WHEN status IN ('pending','retry_wait','sending') THEN 'customer_deleted' ELSE error_code END,
      next_retry_at=NULL,lease_token=NULL,lease_until=NULL
      WHERE ${scope} AND ${webhookPersonal('body_json')}`,
    `UPDATE webhook_interaction_logs SET request_body_json=NULL, confirmation_revision=confirmation_revision+1
      WHERE ${scope} AND ${webhookPersonal('request_body_json')}`,
    `UPDATE ai_inputs SET items_json='[]'
      WHERE account_id IN (SELECT value FROM json_each(${scopeJson})) AND ${personal('items_json')}`,
  ];
}
