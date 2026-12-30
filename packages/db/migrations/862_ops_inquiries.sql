-- 契約前の方からのお問い合わせ（公式サイトのフォームと、専用アドレスへのメール）。契約者のお問い合わせの表は変えない。
CREATE TABLE ops_inquiries (
  id TEXT PRIMARY KEY,
  -- 契約者のお問い合わせと同じ通し番号を使う。
  ticket_no INTEGER NOT NULL UNIQUE,
  -- 押し直しても1件だけ受け付けるための番号。メールで届いた物には無い。
  request_id TEXT UNIQUE,
  channel TEXT NOT NULL CHECK(channel IN ('form','email')),
  company TEXT NOT NULL DEFAULT '',
  name TEXT NOT NULL DEFAULT '',
  email TEXT NOT NULL,
  topic TEXT NOT NULL,
  subject TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT '',
  body_hash TEXT NOT NULL,
  attachments TEXT NOT NULL DEFAULT '[]',
  dropped_attachments INTEGER NOT NULL DEFAULT 0,
  source TEXT,
  stage TEXT NOT NULL DEFAULT 'new' CHECK(stage IN ('new','in_progress','waiting','resolved','closed')),
  priority TEXT NOT NULL DEFAULT 'medium' CHECK(priority IN ('low','medium','high')),
  spam_reason TEXT,
  spam_at TEXT,
  -- 送るメールに付ける、推測できない印。返ってきたメールをこの1件へ入れる。
  thread_token TEXT NOT NULL UNIQUE,
  message_id TEXT UNIQUE,
  received_mail TEXT NOT NULL DEFAULT 'none' CHECK(received_mail IN ('none','sent','failed')),
  first_replied_at TEXT,
  last_message_at TEXT NOT NULL,
  resolved_at TEXT,
  closed_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX ops_inquiries_list ON ops_inquiries(stage, last_message_at DESC) WHERE spam_reason IS NULL;
CREATE INDEX ops_inquiries_spam ON ops_inquiries(spam_at) WHERE spam_reason IS NOT NULL;
CREATE INDEX ops_inquiries_repeat ON ops_inquiries(body_hash, created_at);

CREATE TABLE ops_inquiry_messages (
  id TEXT PRIMARY KEY,
  inquiry_id TEXT NOT NULL REFERENCES ops_inquiries(id) ON DELETE CASCADE,
  author_kind TEXT NOT NULL CHECK(author_kind IN ('lead','ops')),
  author_staff_id TEXT,
  author_name TEXT NOT NULL DEFAULT '',
  body TEXT NOT NULL,
  attachments TEXT NOT NULL DEFAULT '[]',
  dropped_attachments INTEGER NOT NULL DEFAULT 0,
  delivery TEXT NOT NULL CHECK(delivery IN ('received','sending','sent','failed')),
  -- 送れた時に進める状態。送れなかった返信を、もう一度送る時にも使う。
  next_stage TEXT CHECK(next_stage IN ('new','in_progress','waiting','resolved','closed')),
  attempted_at TEXT,
  message_id TEXT UNIQUE,
  created_at TEXT NOT NULL
);
CREATE INDEX ops_inquiry_messages_thread ON ops_inquiry_messages(inquiry_id, created_at, id);

CREATE TABLE ops_inquiry_drafts (
  inquiry_id TEXT PRIMARY KEY REFERENCES ops_inquiries(id) ON DELETE CASCADE,
  body TEXT NOT NULL,
  author_staff_id TEXT,
  updated_at TEXT NOT NULL
);

-- 迷惑メールにしたアドレス。次に届いた物も、迷惑の疑いへ分ける。
CREATE TABLE ops_inquiry_blocked_senders (
  email TEXT PRIMARY KEY,
  created_at TEXT NOT NULL
);
