-- メールの差出人を電子署名で確かめられなかったお問い合わせの印と、続きかもしれない前のやり取り。
ALTER TABLE ops_inquiries ADD COLUMN sender_unverified INTEGER NOT NULL DEFAULT 0 CHECK(sender_unverified IN (0,1));
ALTER TABLE ops_inquiries ADD COLUMN follows_id TEXT REFERENCES ops_inquiries(id) ON DELETE SET NULL;
