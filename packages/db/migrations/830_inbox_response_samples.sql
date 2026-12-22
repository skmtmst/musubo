-- 最初の手動返信を、当時の期限・営業時間設定・実際の返信者で固定保存する。本文は保存しない。
CREATE TABLE inbox_response_samples (
  account_id TEXT NOT NULL REFERENCES line_accounts(id) ON DELETE CASCADE,
  chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
  pending_since TEXT NOT NULL,
  responded_at TEXT NOT NULL,
  due_at TEXT,
  responder_staff_id TEXT REFERENCES staff_members(id) ON DELETE SET NULL,
  minutes REAL NOT NULL CHECK(minutes >= 0),
  sla_enabled INTEGER NOT NULL DEFAULT 0 CHECK(sla_enabled IN (0,1)),
  sla_minutes INTEGER NOT NULL DEFAULT 30 CHECK(sla_minutes BETWEEN 5 AND 1440),
  business_hours_only INTEGER NOT NULL DEFAULT 0 CHECK(business_hours_only IN (0,1)),
  settled INTEGER NOT NULL DEFAULT 1 CHECK(settled IN (0,1)),
  schedule_snapshot_json TEXT,
  PRIMARY KEY (account_id, chat_id, pending_since)
);
CREATE INDEX inbox_response_samples_period ON inbox_response_samples(account_id, responded_at, responder_staff_id);
CREATE INDEX inbox_response_samples_unsettled ON inbox_response_samples(account_id, settled, responded_at) WHERE settled = 0;
CREATE TRIGGER inbox_response_sample_capture AFTER UPDATE OF first_response_at ON chats
WHEN OLD.first_response_at IS NULL AND NEW.first_response_at IS NOT NULL
  AND NEW.pending_since IS NOT NULL AND julianday(NEW.first_response_at)>=julianday(NEW.pending_since)
BEGIN
  INSERT OR IGNORE INTO inbox_response_samples(
    account_id,chat_id,pending_since,responded_at,due_at,responder_staff_id,minutes,
    sla_enabled,sla_minutes,business_hours_only,settled,schedule_snapshot_json
  )
  SELECT * FROM (
    WITH RECURSIVE params AS (
      SELECT
        f.line_account_id AS account_id,
        CAST(ROUND((julianday(NEW.pending_since) - 2440587.5) * 86400000.0) AS INTEGER) AS p_ms,
        CAST(ROUND((julianday(NEW.first_response_at) - 2440587.5) * 86400000.0) AS INTEGER) AS r_ms,
        COALESCE((SELECT sla_enabled FROM inbox_routing_settings WHERE account_id=f.line_account_id), 0) AS sla_on,
        COALESCE((SELECT sla_first_response_minutes FROM inbox_routing_settings WHERE account_id=f.line_account_id), 30) AS sla_min,
        COALESCE((SELECT sla_business_hours_only FROM inbox_routing_settings WHERE account_id=f.line_account_id), 1) AS bh_only,
        (SELECT id FROM rt_stores WHERE line_account_id=f.line_account_id ORDER BY id LIMIT 1) AS store_id,
        (SELECT json_extract(a.value, '$.data.connectionId') FROM account_settings a WHERE a.line_account_id=f.line_account_id AND a.key='sns.google.primary_connection') AS primary_google_id,
        (SELECT CASE WHEN COUNT(*)=COUNT(sm.id) AND COUNT(DISTINCT sm.id)=1 THEN MIN(sm.id) END
         FROM messages_log m LEFT JOIN staff_members sm ON sm.id=m.sent_by_staff_id
         WHERE m.friend_id=NEW.friend_id AND m.line_account_id=f.line_account_id AND m.direction='outgoing'
           AND m.source='manual' AND m.created_at=NEW.first_response_at) AS responder_id
      FROM friends f WHERE f.id=NEW.friend_id AND f.line_account_id IS NOT NULL
    ),
    bounds AS (
      SELECT
        p.*,
        CASE WHEN p.bh_only = 1 AND (
          EXISTS (SELECT 1 FROM booking_settings bs WHERE bs.line_account_id=p.account_id AND COALESCE(bs.timezone, 'Asia/Tokyo') != 'Asia/Tokyo')
          OR (p.store_id IS NOT NULL AND EXISTS (SELECT 1 FROM rt_google_connections gc WHERE gc.store_id=p.store_id))
        ) THEN 1 ELSE 0 END AS needs_js,
        CASE WHEN p.store_id IS NULL THEN NULL ELSE (
          SELECT c.id FROM rt_google_connections c
          WHERE c.store_id=p.store_id
          ORDER BY CASE WHEN c.id IS p.primary_google_id THEN 0 ELSE 1 END, c.sort_order, COALESCE(c.connected_at, ''), c.id
          LIMIT 1
        ) END AS google_conn_id,
        strftime('%Y-%m-%d', (p.p_ms - 2 * 86400000) / 1000, 'unixepoch') AS min_date,
        strftime('%Y-%m-%d', (MAX(p.r_ms, p.p_ms + 373 * 86400000) + 2 * 86400000) / 1000, 'unixepoch') AS max_date,
        (p.p_ms + 32400000) / 86400000 AS start_day_idx,
        CASE
          WHEN OLD.sla_due_at IS NULL AND p.sla_on = 1
            THEN MAX(369, MIN(1100, ((p.r_ms + 32400000) / 86400000) - ((p.p_ms + 32400000) / 86400000)))
          ELSE MIN(1100, ((p.r_ms + 32400000) / 86400000) - ((p.p_ms + 32400000) / 86400000))
        END AS max_n
      FROM params p
    ),
    days(account_id, n, max_n, day_idx, day_date, day_utc_ms, weekday) AS (
      SELECT
        b.account_id,
        0,
        b.max_n,
        b.start_day_idx,
        strftime('%Y-%m-%d', b.start_day_idx * 86400, 'unixepoch'),
        b.start_day_idx * 86400000 - 32400000,
        CAST(strftime('%w', b.start_day_idx * 86400, 'unixepoch') AS INTEGER)
      FROM bounds b WHERE b.bh_only = 1 AND b.needs_js = 0
      UNION ALL
      SELECT
        account_id,
        n + 1,
        max_n,
        day_idx + 1,
        strftime('%Y-%m-%d', (day_idx + 1) * 86400, 'unixepoch'),
        (day_idx + 1) * 86400000 - 32400000,
        CAST(strftime('%w', (day_idx + 1) * 86400, 'unixepoch') AS INTEGER)
      FROM days WHERE n < max_n
    ),
    day_ex AS (
      SELECT
        d.account_id,
        d.day_date,
        d.day_utc_ms,
        d.weekday,
        (SELECT e.id FROM booking_availability_exceptions e
         WHERE e.line_account_id=d.account_id AND e.scope_kind='store'
           AND e.date_from <= d.day_date AND d.day_date <= e.date_to
         LIMIT 1) AS ex_id
      FROM days d
      WHERE NOT EXISTS (
        SELECT 1 FROM style_holidays h WHERE h.line_account_id=d.account_id AND h.date=d.day_date
      )
    ),
    raw_iv(open_ms, close_ms) AS (
      SELECT
        de.day_utc_ms + (CAST(substr(json_extract(je.value, '$.start'), 1, 2) AS INTEGER) * 60 + CAST(substr(json_extract(je.value, '$.start'), 4, 2) AS INTEGER)) * 60000,
        de.day_utc_ms + (CAST(substr(json_extract(je.value, '$.end'), 1, 2) AS INTEGER) * 60 + CAST(substr(json_extract(je.value, '$.end'), 4, 2) AS INTEGER)) * 60000
      FROM day_ex de
      JOIN booking_availability_exceptions e ON e.id=de.ex_id AND e.kind='custom_hours'
      JOIN json_each(e.hours_json) je
      UNION ALL
      SELECT
        de.day_utc_ms + (CAST(substr(bbh.start_time, 1, 2) AS INTEGER) * 60 + CAST(substr(bbh.start_time, 4, 2) AS INTEGER)) * 60000,
        de.day_utc_ms + (CAST(substr(bbh.end_time, 1, 2) AS INTEGER) * 60 + CAST(substr(bbh.end_time, 4, 2) AS INTEGER)) * 60000
      FROM day_ex de
      LEFT JOIN booking_availability_exceptions e ON e.id=de.ex_id
      JOIN booking_settings bs ON bs.line_account_id=de.account_id AND bs.business_hours_configured=1
      JOIN booking_business_hours bbh ON bbh.booking_settings_id=bs.id AND bbh.weekday=de.weekday
      WHERE de.ex_id IS NULL OR e.kind='open'
      UNION ALL
      SELECT
        de.day_utc_ms + 9 * 3600000,
        de.day_utc_ms + 18 * 3600000
      FROM day_ex de
      LEFT JOIN booking_availability_exceptions e ON e.id=de.ex_id
      WHERE (de.ex_id IS NULL OR e.kind='open')
        AND NOT EXISTS (
          SELECT 1 FROM booking_settings bs WHERE bs.line_account_id=de.account_id AND bs.business_hours_configured=1
        )
    ),
    elapsed_clipped AS (
      SELECT
        MAX(b.p_ms, r.open_ms) AS s,
        MIN(b.r_ms, r.close_ms) AS e,
        b.p_ms AS base_ms
      FROM raw_iv r CROSS JOIN bounds b
      WHERE MIN(b.r_ms, r.close_ms) > MAX(b.p_ms, r.open_ms)
    ),
    elapsed_ordered AS (
      SELECT
        s,
        e,
        COALESCE(MAX(e) OVER (ORDER BY s, e ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING), base_ms) AS prev_e
      FROM elapsed_clipped
    ),
    due_clipped AS (
      SELECT
        MAX(b.p_ms, r.open_ms) AS s,
        r.close_ms AS e,
        b.p_ms AS base_ms
      FROM raw_iv r CROSS JOIN bounds b
      WHERE OLD.sla_due_at IS NULL AND b.sla_on = 1 AND b.bh_only = 1 AND b.needs_js = 0
        AND r.close_ms > MAX(b.p_ms, r.open_ms)
    ),
    due_ordered AS (
      SELECT
        s,
        e,
        COALESCE(MAX(e) OVER (ORDER BY s, e ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING), base_ms) AS prev_e
      FROM due_clipped
    ),
    due_disjoint AS (
      SELECT
        MAX(s, prev_e) AS eff_s,
        e - MAX(s, prev_e) AS dur
      FROM due_ordered
      WHERE e > MAX(s, prev_e)
    ),
    due_accum AS (
      SELECT
        eff_s,
        dur,
        SUM(dur) OVER (ORDER BY eff_s ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW) AS cum_dur
      FROM due_disjoint
    )
    SELECT
      b.account_id,
      NEW.id,
      NEW.pending_since,
      NEW.first_response_at,
      CASE
        WHEN OLD.sla_due_at IS NOT NULL THEN OLD.sla_due_at
        WHEN b.sla_on = 0 THEN NULL
        WHEN b.bh_only = 0 THEN
          strftime('%Y-%m-%dT%H:%M:%S', (b.p_ms + b.sla_min * 60000) / 1000, 'unixepoch')
          || printf('.%03dZ', ((b.p_ms + b.sla_min * 60000) % 1000 + 1000) % 1000)
        WHEN b.needs_js = 1 THEN NULL
        ELSE (
          SELECT
            strftime('%Y-%m-%dT%H:%M:%S', (da.eff_s + (b.sla_min * 60000 - (da.cum_dur - da.dur))) / 1000, 'unixepoch')
            || printf('.%03dZ', ((da.eff_s + (b.sla_min * 60000 - (da.cum_dur - da.dur))) % 1000 + 1000) % 1000)
          FROM due_accum da
          WHERE da.cum_dur >= b.sla_min * 60000
          ORDER BY da.eff_s
          LIMIT 1
        )
      END,
      b.responder_id,
      CASE
        WHEN b.bh_only = 0 OR b.needs_js = 1 THEN MAX(0.0, (b.r_ms - b.p_ms) / 60000.0)
        ELSE COALESCE((SELECT SUM(MAX(0, eo.e - MAX(eo.s, eo.prev_e))) / 60000.0 FROM elapsed_ordered eo), 0.0)
      END,
      b.sla_on,
      b.sla_min,
      b.bh_only,
      CASE WHEN b.needs_js = 1 THEN 0 ELSE 1 END,
      CASE WHEN b.needs_js = 1 THEN json_object(
        'timezone', COALESCE((SELECT bs.timezone FROM booking_settings bs WHERE bs.line_account_id=b.account_id), 'Asia/Tokyo'),
        'configured', COALESCE((SELECT bs.business_hours_configured FROM booking_settings bs WHERE bs.line_account_id=b.account_id), 0),
        'hours', COALESCE((SELECT json_group_array(json_object('weekday', bbh.weekday, 'start_time', bbh.start_time, 'end_time', bbh.end_time)) FROM booking_settings bs JOIN booking_business_hours bbh ON bbh.booking_settings_id=bs.id WHERE bs.line_account_id=b.account_id AND bs.business_hours_configured=1), json('[]')),
        'holidays', COALESCE((SELECT json_group_array(h.date) FROM style_holidays h WHERE h.line_account_id=b.account_id AND h.date>=b.min_date AND h.date<=b.max_date), json('[]')),
        'exceptions', COALESCE((SELECT json_group_array(json_object('date_from', e.date_from, 'date_to', e.date_to, 'kind', e.kind, 'hours_json', e.hours_json)) FROM booking_availability_exceptions e WHERE e.line_account_id=b.account_id AND e.scope_kind='store' AND e.date_to>=b.min_date AND e.date_from<=b.max_date), json('[]')),
        'google', CASE WHEN b.google_conn_id IS NULL THEN NULL ELSE json_object(
          'id', b.google_conn_id,
          'status', (SELECT c.status FROM rt_google_connections c WHERE c.id=b.google_conn_id AND c.store_id=b.store_id),
          'locationName', (SELECT c.location_name FROM rt_google_connections c WHERE c.id=b.google_conn_id AND c.store_id=b.store_id),
          'profileLocation', (SELECT gp.location_name FROM rt_google_profiles gp WHERE gp.store_id=b.store_id AND (gp.connection_id=b.google_conn_id OR gp.connection_id IS NULL) ORDER BY CASE WHEN gp.connection_id IS NULL THEN 1 ELSE 0 END LIMIT 1),
          'profileJson', (SELECT gp.profile_json FROM rt_google_profiles gp WHERE gp.store_id=b.store_id AND (gp.connection_id=b.google_conn_id OR gp.connection_id IS NULL) ORDER BY CASE WHEN gp.connection_id IS NULL THEN 1 ELSE 0 END LIMIT 1)
        ) END
      ) ELSE NULL END
    FROM bounds b
  ); END;
-- 一括割当は要求時の未割当を固定し、分割実行して途中から再開する。
CREATE TABLE inbox_assignment_jobs (
 id TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES line_accounts(id) ON DELETE CASCADE,
 idempotency_key TEXT NOT NULL, actor_staff_id TEXT NOT NULL,
 status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','running','succeeded','failed')),
 assigned INTEGER NOT NULL DEFAULT 0, skipped INTEGER NOT NULL DEFAULT 0, total INTEGER NOT NULL DEFAULT 0,
 lease_owner TEXT, lease_until INTEGER, attempts INTEGER NOT NULL DEFAULT 0,
 created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
 UNIQUE(account_id,idempotency_key)
);
CREATE INDEX inbox_assignment_jobs_due ON inbox_assignment_jobs(status,lease_until,created_at);
CREATE UNIQUE INDEX inbox_assignment_one_active ON inbox_assignment_jobs(account_id) WHERE status IN ('pending','running');
CREATE TABLE inbox_assignment_job_items (
 job_id TEXT NOT NULL REFERENCES inbox_assignment_jobs(id) ON DELETE CASCADE,
 chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
 status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','assigned','skipped')),
 PRIMARY KEY(job_id,chat_id)
);
-- 営業開始の再割当は店ごとに続きを保存する。
CREATE TABLE inbox_assignment_opening_runs (
 account_id TEXT PRIMARY KEY REFERENCES line_accounts(id) ON DELETE CASCADE,
 window_start INTEGER, cursor TEXT NOT NULL DEFAULT '', next_check INTEGER NOT NULL DEFAULT 0,
 lease_owner TEXT, lease_until INTEGER
);
-- 無効化された担当者には新しい受信を割り当てず、未割当へ戻す。
CREATE TRIGGER inbox_unassign_inactive_staff AFTER UPDATE OF is_active ON staff_members WHEN OLD.is_active=1 AND NEW.is_active=0 BEGIN UPDATE chats SET assignee_staff_id=NULL,assigned_by=NULL,assigned_at=NULL,assignment_token=NULL,revision=revision+1 WHERE assignee_staff_id=NEW.id AND status!='resolved'; END;
