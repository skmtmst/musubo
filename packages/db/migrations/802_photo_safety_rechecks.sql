-- 安全確認が未完了の既存写真は、人による判断まで公開を止める。
CREATE INDEX idx_media_file_scans_account_subject ON media_file_scans(line_account_id, subject_kind, subject_id);
CREATE TABLE photo_safety_rechecks (
  photo_id TEXT PRIMARY KEY REFERENCES nen_photo_submissions(id) ON DELETE CASCADE,
  line_account_id TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('pending','ready','approved','rejected','reupload')),
  revision INTEGER NOT NULL DEFAULT 1,
  lock_token TEXT, lock_acquired_at TEXT, lock_actor_id TEXT,
  scan_id TEXT, scan_revision INTEGER,
  original_key TEXT, original_etag TEXT, original_sha256 TEXT,
  review_key TEXT, review_etag TEXT, public_key TEXT, public_etag TEXT,
  updated_at TEXT NOT NULL
);
CREATE TABLE photo_safety_recheck_events (
  id TEXT PRIMARY KEY,
  photo_id TEXT REFERENCES nen_photo_submissions(id) ON DELETE SET NULL,
  photo_id_history TEXT,
  line_account_id TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  action TEXT NOT NULL,
  outcome TEXT NOT NULL,
  reason TEXT,
  interrupted_actor_id TEXT, interrupted_at TEXT,
  revision INTEGER NOT NULL,
  scan_id TEXT, scan_revision INTEGER,
  original_etag TEXT, original_sha256 TEXT, review_etag TEXT, public_etag TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_photo_safety_events_photo ON photo_safety_recheck_events(photo_id, created_at);
CREATE TRIGGER photo_safety_events_history_insert AFTER INSERT ON photo_safety_recheck_events BEGIN UPDATE photo_safety_recheck_events SET photo_id_history = COALESCE(NEW.photo_id, NEW.photo_id_history) WHERE id = NEW.id; END;
CREATE TRIGGER photo_safety_events_history_detach AFTER UPDATE OF photo_id ON photo_safety_recheck_events BEGIN UPDATE photo_safety_recheck_events SET photo_id_history = COALESCE(NEW.photo_id, OLD.photo_id, OLD.photo_id_history) WHERE id = NEW.id; END;
INSERT INTO photo_safety_rechecks(photo_id,line_account_id,status,updated_at)
SELECT p.id,p.line_account_id,'pending',strftime('%Y-%m-%dT%H:%M:%fZ','now')
FROM nen_photo_submissions p
WHERE p.line_account_id IS NOT NULL
  AND NOT ((SELECT COUNT(*) FROM media_file_scans s WHERE s.subject_kind='photo'
     AND s.subject_id=p.id AND s.line_account_id=p.line_account_id) = 1
    AND (SELECT COUNT(*) FROM media_file_scans s WHERE s.subject_kind='photo'
     AND s.subject_id=p.id AND s.line_account_id=p.line_account_id AND s.status='clean') = 1);
