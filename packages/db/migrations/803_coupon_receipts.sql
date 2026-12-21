-- 追加だけ。今ある表の作り直し・データの書き換えはしない。
-- お客さまが受け取ったクーポンの記録。同じ人・同じクーポンは1行。クーポンを消しても記録は残す。
CREATE TABLE coupon_receipts (
  id TEXT PRIMARY KEY,
  line_account_id TEXT NOT NULL REFERENCES line_accounts(id),
  asset_id TEXT NOT NULL,
  friend_id TEXT NOT NULL REFERENCES friends(id),
  source TEXT NOT NULL,
  asset_name TEXT NOT NULL,
  payload_snapshot TEXT NOT NULL,
  created_at TEXT NOT NULL,
  received_at TEXT NOT NULL,
  UNIQUE (asset_id, friend_id)
);
CREATE INDEX idx_coupon_receipts_friend ON coupon_receipts(line_account_id, friend_id);
CREATE INDEX idx_coupon_receipts_asset ON coupon_receipts(asset_id);

-- 使用の取り消しは記録を消さず、回数を数えるときだけ除く。
ALTER TABLE coupon_redemptions ADD COLUMN revoked_at TEXT;
ALTER TABLE coupon_redemptions ADD COLUMN revoked_by TEXT;
ALTER TABLE coupon_redemptions ADD COLUMN coupon_receipt_id TEXT REFERENCES coupon_receipts(id);

-- 公開を止めたクーポンは新しく配れない。受け取り済みの人は期限まで使える。
ALTER TABLE broadcast_message_assets ADD COLUMN coupon_stopped_at TEXT;

-- 送信の記録（messages_log）と同じ書き込みで受け取りを残す。
-- 配信・テンプレート送信・友だち追加時・シナリオなど、送る道ごとの処理は変えない。
-- 試し送りは数えない。カードの中の「クーポンを見る」の行き先からクーポンを読む。
CREATE TRIGGER messages_log_coupon_receipt
AFTER INSERT ON messages_log
WHEN NEW.direction = 'outgoing' AND NEW.line_account_id IS NOT NULL
  AND (NEW.delivery_type IS NULL OR NEW.delivery_type <> 'test')
  AND instr(NEW.content, 'page=coupons&couponId=') > 0
BEGIN
  INSERT OR IGNORE INTO coupon_receipts
    (id, line_account_id, asset_id, friend_id, source, asset_name, payload_snapshot, created_at, received_at)
  SELECT lower(hex(randomblob(16))), NEW.line_account_id, a.id, NEW.friend_id,
    CASE WHEN NEW.broadcast_id IS NOT NULL THEN 'broadcast'
         WHEN NEW.scenario_step_id IS NOT NULL THEN 'scenario'
         ELSE COALESCE(NEW.source, 'message') END,
    a.name, a.payload_json, NEW.created_at, NEW.created_at
  FROM broadcast_message_assets a
  WHERE a.id = substr(NEW.content, instr(NEW.content, 'page=coupons&couponId=') + 22, 36)
    AND a.kind = 'coupon' AND a.line_account_id = NEW.line_account_id
    AND a.published_version >= 1; END;
