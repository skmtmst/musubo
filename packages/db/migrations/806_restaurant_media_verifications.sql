-- 予約サイトの確認メール（暗証番号・確認リンク）と、その媒体が取り込みアドレスにつながったかの状態。
-- 1店舗・1媒体につき1行。新しい確認メールが届いたら同じ行を置き換える。
-- 暗証番号とリンクは、接続済みになるか期限が切れたら消す（pin・url を NULL にする）。
-- 適用は検証のみ（12/11 Masato 承認済み）。本番は別に承認を取る。
CREATE TABLE IF NOT EXISTS rt_media_verifications (
  id TEXT PRIMARY KEY,
  store_id TEXT NOT NULL REFERENCES rt_stores(id) ON DELETE CASCADE,
  media_id TEXT NOT NULL REFERENCES rt_media(id),
  method TEXT NOT NULL CHECK (method IN ('pin', 'link', 'auto_link')),
  status TEXT NOT NULL DEFAULT 'waiting'
    CHECK (status IN ('waiting', 'checking', 'connected', 'expired', 'auto_failed')),
  pin TEXT CHECK (pin IS NULL OR (length(pin) BETWEEN 4 AND 8 AND pin NOT GLOB '*[^0-9]*')),
  url TEXT CHECK (url IS NULL OR (url LIKE 'https://%' AND length(url) <= 600)),
  inbound_email_id TEXT REFERENCES rt_inbound_emails(id),
  received_at TEXT NOT NULL DEFAULT (datetime('now')),
  expires_at TEXT,
  started_at TEXT,
  connected_at TEXT,
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (store_id, media_id)
);

-- 食べログの確認メールは noreply@tabelog.com から届く（予約の通知は owner_support@tabelog.com）。
UPDATE rt_media
  SET sender_addresses = json_insert(sender_addresses, '$[#]', 'noreply@tabelog.com')
  WHERE code = 'tabelog'
    AND NOT EXISTS (
      SELECT 1 FROM json_each(rt_media.sender_addresses) WHERE lower(CAST(value AS TEXT)) = 'noreply@tabelog.com'
    );

-- 確認メールは予約の取り込み件数・最後に届いた時刻・読めなかった数に入れない。
ALTER TABLE rt_inbound_emails ADD COLUMN is_verification INTEGER NOT NULL DEFAULT 0
  CHECK (is_verification IN (0, 1));
