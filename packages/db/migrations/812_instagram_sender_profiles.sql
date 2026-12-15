-- Instagram DMの送り主プロフィール（ユーザー名・写真URL・写真保存時刻・失敗時の再試行待ち時刻）。新規表のみ。
CREATE TABLE instagram_sender_profiles (
  line_account_id TEXT NOT NULL REFERENCES line_accounts(id),
  instagram_id TEXT NOT NULL,
  sender_id TEXT NOT NULL,
  username TEXT,
  name TEXT,
  picture_url TEXT,
  picture_fetched_at TEXT,
  last_failed_at TEXT,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (line_account_id, instagram_id, sender_id)
);

CREATE INDEX idx_instagram_sender_profiles_refresh
  ON instagram_sender_profiles(line_account_id, instagram_id, picture_fetched_at, last_failed_at);
