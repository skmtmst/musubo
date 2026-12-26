-- お店のメールにログインして読み、受信箱から返信できるようにする。今あるメールは消さず、値も変えない。
CREATE TABLE account_email_logins (
  connection_id TEXT PRIMARY KEY REFERENCES account_email_connections(id) ON DELETE CASCADE,
  provider TEXT NOT NULL CHECK(provider IN ('gmail','domain','yahoo','outlook')),
  imap_host TEXT NOT NULL,
  smtp_host TEXT NOT NULL,
  smtp_port INTEGER NOT NULL CHECK(smtp_port IN (465,587)),
  password_encrypted TEXT NOT NULL,
  -- 受信トレイの世代と、読み終わった番号。つなぐ前に届いていたメールは取り込まない。
  uid_validity TEXT NOT NULL,
  last_uid INTEGER NOT NULL,
  -- いま読んでいる番号と、読もうとした回数。読むたびに落ちる1通で、後ろのメールを止めない。
  reading_uid INTEGER,
  reading_count INTEGER NOT NULL DEFAULT 0,
  polled_at INTEGER NOT NULL DEFAULT 0,
  refused_count INTEGER NOT NULL DEFAULT 0,
  failed_at TEXT,
  updated_at TEXT NOT NULL
);
CREATE INDEX account_email_logins_due ON account_email_logins(polled_at) WHERE failed_at IS NULL;

-- お店が自分で解除した接続だけを、もう一度同じアドレスでつないだ時に戻す。持ち主が変わった店では戻さない。
ALTER TABLE account_email_connections ADD COLUMN restorable INTEGER NOT NULL DEFAULT 0;
-- 返信先（Reply-To）を相手とした時に、メールの差出人が別だった場合だけ残す。
ALTER TABLE account_email_threads ADD COLUMN sender_email TEXT;
ALTER TABLE account_email_messages ADD COLUMN direction TEXT NOT NULL DEFAULT 'incoming' CHECK(direction IN ('incoming','outgoing'));
ALTER TABLE account_email_messages ADD COLUMN message_id TEXT;
ALTER TABLE account_email_messages ADD COLUMN reference_ids TEXT;
ALTER TABLE account_email_messages ADD COLUMN send_status TEXT CHECK(send_status IN ('sending','sent','unknown'));
ALTER TABLE account_email_messages ADD COLUMN sent_by_staff_id TEXT;
ALTER TABLE account_email_messages ADD COLUMN sent_by_staff_name TEXT;
CREATE INDEX account_email_incoming ON account_email_messages(thread_id,created_at DESC,id DESC) WHERE direction='incoming';

-- 受け取った時だけ未対応に戻す。返信を記録しても、未対応・未読・件名は動かさない。
DROP TRIGGER account_email_received;
CREATE TRIGGER account_email_received AFTER INSERT ON account_email_messages WHEN NEW.direction='incoming' BEGIN
  UPDATE account_email_threads SET status='unread', revision=revision+1, last_message_at = MAX(last_message_at, NEW.created_at),
    subject = CASE WHEN NEW.created_at >= last_message_at THEN NEW.subject ELSE subject END
  WHERE id = NEW.thread_id; END;
CREATE TRIGGER account_email_forget_login AFTER UPDATE OF status ON account_email_connections
WHEN NEW.status='revoked' BEGIN
  DELETE FROM account_email_logins WHERE connection_id=NEW.id; END;
CREATE TRIGGER account_email_tenant_seal AFTER UPDATE OF tenant_id ON line_accounts
WHEN OLD.tenant_id IS NOT NEW.tenant_id BEGIN
  UPDATE account_email_connections SET restorable=0 WHERE account_id=OLD.id; END;
