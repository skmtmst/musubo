-- 所属不明の予約メールを運営が確認した印。メール削除時は印も消す。
CREATE TABLE rt_unattributed_email_reviews (
  inbound_email_id TEXT PRIMARY KEY REFERENCES rt_inbound_emails(id) ON DELETE CASCADE,
  reviewed_at TEXT NOT NULL,
  reviewed_by_staff_id TEXT NOT NULL
);
