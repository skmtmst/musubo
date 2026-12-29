-- 追加だけ。今ある表の作り直し・既存の行の書き換えはしない（前からの行は新しい列が NULL のまま）。
-- 受付の停止・再開を「今の望む状態（版つき）」と「相手へ送った操作」でそろえるための記録。

-- 送信の台帳：受付の操作が、どの版の状態を作るための物か・相手に届いたか・いつ送り始めて返事を受けたか。
ALTER TABLE rt_delivery_dispatches ADD COLUMN target_version INTEGER
  CHECK (target_version IS NULL OR (typeof(target_version) = 'integer' AND target_version >= 0));
ALTER TABLE rt_delivery_dispatches ADD COLUMN reach TEXT
  CHECK (reach IS NULL OR reach IN ('not_sent', 'rejected', 'unknown', 'delivered'));
-- 停止で相手へ送った期限（秒）。期限の違う停止を「違う操作」と見分ける。
ALTER TABLE rt_delivery_dispatches ADD COLUMN sent_stop_until INTEGER
  CHECK (sent_stop_until IS NULL OR typeof(sent_stop_until) = 'integer');
-- 送り始め・返事を受けた時刻（ミリ秒）。Worker の時計ではなく、書き込みの文の中で DB の時刻を入れる。
ALTER TABLE rt_delivery_dispatches ADD COLUMN started_at_ms INTEGER
  CHECK (started_at_ms IS NULL OR typeof(started_at_ms) = 'integer');
ALTER TABLE rt_delivery_dispatches ADD COLUMN completed_at_ms INTEGER
  CHECK (completed_at_ms IS NULL OR typeof(completed_at_ms) = 'integer');
CREATE INDEX IF NOT EXISTS rt_delivery_dispatches_intake_version
  ON rt_delivery_dispatches(store_id, target_kind, target_id, target_version);

-- 受付の状態：相手の状態を確かめてほしい印（付けた時刻と版）と、［確かめました］で確認済みにした版。
ALTER TABLE rt_delivery_service_states ADD COLUMN needs_check_since INTEGER
  CHECK (needs_check_since IS NULL OR typeof(needs_check_since) = 'integer');
ALTER TABLE rt_delivery_service_states ADD COLUMN needs_check_version INTEGER
  CHECK (needs_check_version IS NULL OR typeof(needs_check_version) = 'integer');
ALTER TABLE rt_delivery_service_states ADD COLUMN checked_through_version INTEGER
  CHECK (checked_through_version IS NULL OR typeof(checked_through_version) = 'integer');
