-- サロン向け顧客カルテ（毎回の固定注意・来店ごとの記録・非公開施術写真）。
-- 既存表の作り直しは行わない。お客さま向け（LIFF）からは参照しない。

-- 1. 友だちごとの「毎回の注意（固定）」
CREATE TABLE salon_friend_chart_notes (
  friend_id           TEXT NOT NULL REFERENCES friends(id) ON DELETE CASCADE,
  line_account_id     TEXT NOT NULL REFERENCES line_accounts(id) ON DELETE CASCADE,
  caution_note        TEXT NOT NULL DEFAULT '' CHECK (length(caution_note) <= 2000),
  is_attention        INTEGER NOT NULL DEFAULT 0 CHECK (is_attention IN (0, 1)),
  lock_version        INTEGER NOT NULL DEFAULT 1 CHECK (lock_version > 0),
  updated_by_staff_id TEXT REFERENCES staff_members(id) ON DELETE SET NULL,
  created_at          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%f', 'now', '+9 hours')),
  updated_at          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%f', 'now', '+9 hours')),
  PRIMARY KEY (friend_id, line_account_id)
);

CREATE INDEX idx_salon_friend_chart_notes_account
  ON salon_friend_chart_notes(line_account_id);

CREATE TRIGGER salon_friend_chart_notes_scope_insert BEFORE INSERT ON salon_friend_chart_notes WHEN NOT EXISTS ( SELECT 1 FROM friends f WHERE f.id = NEW.friend_id AND f.line_account_id = NEW.line_account_id ) BEGIN SELECT RAISE(ABORT, 'salon_chart_note_scope_invalid'); END;

CREATE TRIGGER salon_friend_chart_notes_scope_update BEFORE UPDATE OF friend_id, line_account_id ON salon_friend_chart_notes WHEN NOT EXISTS ( SELECT 1 FROM friends f WHERE f.id = NEW.friend_id AND f.line_account_id = NEW.line_account_id ) BEGIN SELECT RAISE(ABORT, 'salon_chart_note_scope_invalid'); END;

-- 2. 来店ごとのカルテ本体
CREATE TABLE salon_visit_charts (
  id                     TEXT PRIMARY KEY,
  line_account_id        TEXT NOT NULL REFERENCES line_accounts(id) ON DELETE CASCADE,
  friend_id              TEXT NOT NULL REFERENCES friends(id) ON DELETE CASCADE,
  -- 予約からの来店は予約IDを結ぶ（予約なし来店はNULL。予約削除時は記録を失わないようSET NULL）。
  booking_id             TEXT REFERENCES bookings(id) ON DELETE SET NULL,
  staff_id               TEXT REFERENCES staff(id) ON DELETE SET NULL,
  visit_date             TEXT NOT NULL CHECK (
                           visit_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'
                           AND date(visit_date) IS visit_date
                         ),
  visit_time_label       TEXT CHECK (visit_time_label IS NULL OR length(visit_time_label) <= 40),
  menu_summary           TEXT NOT NULL DEFAULT '' CHECK (length(menu_summary) <= 200),
  visibility_scope       TEXT NOT NULL DEFAULT 'all_staff'
                         CHECK (visibility_scope IN ('all_staff', 'assigned_and_managers')),
  treatment_summary      TEXT NOT NULL CHECK (length(trim(treatment_summary)) > 0 AND length(treatment_summary) <= 4000),
  formula_note           TEXT NOT NULL DEFAULT '' CHECK (length(formula_note) <= 4000),
  next_proposal          TEXT NOT NULL DEFAULT '' CHECK (length(next_proposal) <= 2000),
  caution_note           TEXT NOT NULL DEFAULT '' CHECK (length(caution_note) <= 2000),
  lifecycle_status       TEXT NOT NULL DEFAULT 'active'
                         CHECK (lifecycle_status IN ('active', 'archiving', 'archived')),
  archived_at            TEXT,
  archived_by_staff_id   TEXT REFERENCES staff_members(id) ON DELETE SET NULL,
  lock_version           INTEGER NOT NULL DEFAULT 1 CHECK (lock_version > 0),
  created_by_staff_id    TEXT REFERENCES staff_members(id) ON DELETE SET NULL,
  updated_by_staff_id    TEXT REFERENCES staff_members(id) ON DELETE SET NULL,
  created_at             TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%f', 'now', '+9 hours')),
  updated_at             TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%f', 'now', '+9 hours'))
);

-- 現役・保管進行中の予約カルテは1予約につき1件に制限し、誤記でarchivedになった後は再作成を許す。
CREATE UNIQUE INDEX idx_salon_visit_charts_active_booking
  ON salon_visit_charts(line_account_id, booking_id)
  WHERE booking_id IS NOT NULL AND lifecycle_status <> 'archived';

CREATE INDEX idx_salon_visit_charts_friend_date
  ON salon_visit_charts(friend_id, visit_date DESC, created_at DESC, line_account_id)
  WHERE lifecycle_status = 'active';

CREATE INDEX idx_salon_visit_charts_archiving
  ON salon_visit_charts(lifecycle_status, updated_at ASC, id ASC)
  WHERE lifecycle_status = 'archiving';

-- 作成時と所属列の変更時に友だち・予約・担当の店舗を照合する。引き継ぎ済みの記録の保管や外部キーのNULL化は許す。
CREATE TRIGGER salon_visit_charts_scope_insert BEFORE INSERT ON salon_visit_charts WHEN NOT EXISTS ( SELECT 1 FROM friends f WHERE f.id = NEW.friend_id AND f.line_account_id = NEW.line_account_id ) OR ( NEW.booking_id IS NOT NULL AND NOT EXISTS ( SELECT 1 FROM bookings b WHERE b.id = NEW.booking_id AND b.line_account_id = NEW.line_account_id AND b.friend_id = NEW.friend_id ) ) OR ( NEW.staff_id IS NOT NULL AND NOT EXISTS ( SELECT 1 FROM staff s WHERE s.id = NEW.staff_id AND s.line_account_id = NEW.line_account_id ) ) BEGIN SELECT RAISE(ABORT, 'salon_visit_chart_scope_invalid'); END;

CREATE TRIGGER salon_visit_charts_scope_update BEFORE UPDATE OF line_account_id, friend_id, booking_id, staff_id, lifecycle_status ON salon_visit_charts WHEN NEW.friend_id IS NOT OLD.friend_id OR NEW.line_account_id IS NOT OLD.line_account_id OR ( (NEW.booking_id IS NOT OLD.booking_id OR NEW.friend_id IS NOT OLD.friend_id OR NEW.line_account_id IS NOT OLD.line_account_id) AND NEW.booking_id IS NOT NULL AND NOT EXISTS ( SELECT 1 FROM bookings b WHERE b.id = NEW.booking_id AND b.line_account_id = NEW.line_account_id AND b.friend_id = NEW.friend_id ) ) OR ( (NEW.staff_id IS NOT OLD.staff_id OR NEW.line_account_id IS NOT OLD.line_account_id) AND NEW.staff_id IS NOT NULL AND NOT EXISTS ( SELECT 1 FROM staff s WHERE s.id = NEW.staff_id AND s.line_account_id = NEW.line_account_id ) ) OR ( OLD.lifecycle_status = 'archived' AND NEW.lifecycle_status <> 'archived' ) BEGIN SELECT RAISE(ABORT, 'salon_visit_chart_scope_invalid'); END;

-- 3. カルテの非公開写真（R2の private/salon-charts/... を指す。公開URLは作らない。初版はJPEG/PNG/WebPのみ）
CREATE TABLE salon_visit_chart_photos (
  id                   TEXT PRIMARY KEY,
  line_account_id      TEXT NOT NULL REFERENCES line_accounts(id) ON DELETE CASCADE,
  friend_id            TEXT NOT NULL REFERENCES friends(id) ON DELETE CASCADE,
  chart_id             TEXT REFERENCES salon_visit_charts(id) ON DELETE CASCADE,
  r2_key               TEXT NOT NULL UNIQUE,
  filename             TEXT NOT NULL CHECK (length(filename) <= 200),
  caption              TEXT NOT NULL DEFAULT '' CHECK (length(caption) <= 100),
  mime_type            TEXT NOT NULL CHECK (
                         mime_type IN ('image/jpeg', 'image/png', 'image/webp')
                       ),
  size_bytes           INTEGER NOT NULL CHECK (size_bytes > 0 AND size_bytes <= 10485760),
  sort_order           INTEGER NOT NULL DEFAULT 0 CHECK (sort_order >= 0),
  scan_id              TEXT NOT NULL REFERENCES media_file_scans(id) ON DELETE RESTRICT,
  uploaded_by_staff_id TEXT REFERENCES staff_members(id) ON DELETE SET NULL,
  created_at           TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%f', 'now', '+9 hours')),
  purge_status         TEXT NOT NULL DEFAULT 'uploading'
                       CHECK (purge_status IN ('uploading', 'active', 'deleting', 'purged')),
  upload_expires_at    TEXT,
  delete_claimed_at    TEXT,
  deleted_at           TEXT,
  deletion_reason      TEXT CHECK (
                         deletion_reason IS NULL
                         OR deletion_reason IN ('removed', 'chart_archived', 'abandoned', 'unsafe', 'upload_expired')
                       ),
  CHECK (
    (purge_status = 'uploading' AND chart_id IS NULL AND upload_expires_at IS NOT NULL AND julianday(upload_expires_at) IS NOT NULL)
    OR (purge_status <> 'uploading')
  )
);

CREATE INDEX idx_salon_visit_chart_photos_chart
  ON salon_visit_chart_photos(chart_id, sort_order ASC, id ASC)
  WHERE purge_status = 'active';

CREATE INDEX idx_salon_visit_chart_photos_uploading_cleanup
  ON salon_visit_chart_photos(purge_status, upload_expires_at ASC, id ASC)
  WHERE purge_status = 'uploading';

CREATE INDEX idx_salon_visit_chart_photos_abandoned_cleanup
  ON salon_visit_chart_photos(purge_status, created_at ASC, id ASC)
  WHERE chart_id IS NULL AND purge_status = 'active';

CREATE INDEX idx_salon_visit_chart_photos_deleting_cleanup
  ON salon_visit_chart_photos(purge_status, delete_claimed_at ASC, id ASC)
  WHERE purge_status = 'deleting';

CREATE INDEX idx_media_file_scans_salon_unsafe
  ON media_file_scans(subject_kind, updated_at DESC, id ASC)
  WHERE subject_kind = 'generic_image'
    AND substr(subject_id, 1, 21) = 'private/salon-charts/'
    AND (
      status = 'quarantined'
      OR (status = 'rejected' AND reason_code IS NOT 'check_interrupted')
    );

CREATE TRIGGER salon_visit_chart_photos_scope_insert BEFORE INSERT ON salon_visit_chart_photos WHEN NOT EXISTS ( SELECT 1 FROM friends f WHERE f.id = NEW.friend_id AND f.line_account_id = NEW.line_account_id ) OR ( NEW.chart_id IS NOT NULL AND ( NEW.purge_status <> 'active' OR NOT EXISTS ( SELECT 1 FROM salon_visit_charts c WHERE c.id = NEW.chart_id AND c.line_account_id = NEW.line_account_id AND c.friend_id = NEW.friend_id AND c.lifecycle_status = 'active' ) ) ) BEGIN SELECT RAISE(ABORT, 'salon_chart_photo_scope_invalid'); END;

-- 所有列（line_account_id / friend_id / r2_key / scan_id / uploaded_by_staff_id ※staff_members削除のSET NULLを除く）の不変性、
-- 親カルテとの所属再照合、一度添付した写真の移動・切り離し禁止、および uploading->active->deleting->purged の逆行・未完了添付をDB層で禁止する。
CREATE TRIGGER salon_visit_chart_photos_scope_update BEFORE UPDATE ON salon_visit_chart_photos WHEN NEW.line_account_id <> OLD.line_account_id OR NEW.friend_id <> OLD.friend_id OR NEW.r2_key <> OLD.r2_key OR NEW.scan_id <> OLD.scan_id OR (NEW.uploaded_by_staff_id IS NOT OLD.uploaded_by_staff_id AND (NEW.uploaded_by_staff_id IS NOT NULL OR EXISTS (SELECT 1 FROM staff_members owner WHERE owner.id=OLD.uploaded_by_staff_id))) OR (OLD.chart_id IS NOT NULL AND (NEW.chart_id IS NULL OR NEW.chart_id <> OLD.chart_id)) OR (OLD.purge_status <> 'uploading' AND NEW.purge_status = 'uploading') OR (OLD.purge_status IN ('deleting', 'purged') AND NEW.purge_status = 'active') OR (OLD.purge_status = 'purged' AND NEW.purge_status <> 'purged') OR (OLD.deleted_at IS NOT NULL AND NEW.deleted_at IS NULL) OR ( NEW.chart_id IS NOT NULL AND ( (OLD.chart_id IS NULL AND (OLD.purge_status <> 'active' OR OLD.deleted_at IS NOT NULL)) OR (NEW.purge_status = 'active' AND ( NEW.deleted_at IS NOT NULL OR NOT EXISTS ( SELECT 1 FROM salon_visit_charts c WHERE c.id = NEW.chart_id AND c.line_account_id = NEW.line_account_id AND c.friend_id = NEW.friend_id AND c.lifecycle_status = 'active' ) )) OR (NEW.purge_status <> 'active' AND NOT EXISTS ( SELECT 1 FROM salon_visit_charts c WHERE c.id = NEW.chart_id AND c.line_account_id = NEW.line_account_id AND c.friend_id = NEW.friend_id )) ) ) BEGIN SELECT RAISE( ABORT, CASE WHEN NEW.line_account_id <> OLD.line_account_id OR NEW.friend_id <> OLD.friend_id OR NEW.r2_key <> OLD.r2_key OR NEW.scan_id <> OLD.scan_id OR (NEW.uploaded_by_staff_id IS NOT OLD.uploaded_by_staff_id AND (NEW.uploaded_by_staff_id IS NOT NULL OR EXISTS (SELECT 1 FROM staff_members owner WHERE owner.id=OLD.uploaded_by_staff_id))) THEN 'salon_chart_photo_immutable_column' WHEN OLD.chart_id IS NOT NULL AND (NEW.chart_id IS NULL OR NEW.chart_id <> OLD.chart_id) THEN 'salon_chart_photo_reattach_forbidden' WHEN (OLD.purge_status <> 'uploading' AND NEW.purge_status = 'uploading') OR (OLD.purge_status IN ('deleting', 'purged') AND NEW.purge_status = 'active') OR (OLD.purge_status = 'purged' AND NEW.purge_status <> 'purged') OR (OLD.deleted_at IS NOT NULL AND NEW.deleted_at IS NULL) OR (OLD.chart_id IS NULL AND NEW.chart_id IS NOT NULL AND (OLD.purge_status <> 'active' OR OLD.deleted_at IS NOT NULL)) THEN 'salon_chart_photo_revive_forbidden' ELSE 'salon_chart_photo_scope_invalid' END ); END;

CREATE INDEX idx_salon_visit_charts_friend_id ON salon_visit_charts(friend_id);

CREATE INDEX idx_salon_visit_charts_booking_id ON salon_visit_charts(booking_id);

CREATE INDEX idx_salon_visit_chart_photos_friend_id ON salon_visit_chart_photos(friend_id);

CREATE INDEX idx_salon_visit_chart_photos_scan_id ON salon_visit_chart_photos(scan_id);

CREATE INDEX idx_salon_visit_chart_photos_chart_id ON salon_visit_chart_photos(chart_id);

CREATE INDEX idx_salon_friend_chart_notes_updated_by_staff_id ON salon_friend_chart_notes(updated_by_staff_id);

CREATE INDEX idx_salon_visit_charts_created_by_staff_id ON salon_visit_charts(created_by_staff_id);

CREATE INDEX idx_salon_visit_charts_updated_by_staff_id ON salon_visit_charts(updated_by_staff_id);

CREATE INDEX idx_salon_visit_charts_archived_by_staff_id ON salon_visit_charts(archived_by_staff_id);

CREATE INDEX idx_salon_visit_charts_staff_id ON salon_visit_charts(staff_id);

CREATE INDEX idx_salon_visit_chart_photos_uploaded_by_staff_id ON salon_visit_chart_photos(uploaded_by_staff_id);
