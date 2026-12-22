-- 飲食店の予約と追加5画面の既定を保存済み権限へ一度配る。
-- 採番は統合前に本線・公開PRの使用番号と照合する。
-- 検証D1へ本移行を先に適用し、その後に同じPRのWorkerを配備する。
-- 既存のedit/viewは個別の意思として保持し、欠けた鍵だけを補う。
-- custom/未分類(full)/統括/owner/adminは推定して権限を広げない。
-- 通常のD1 migration履歴で一度だけ実行する。後日の明示noneへ再配布しない。
WITH defaults(key, operations_level, reception_level) AS (
  VALUES
    ('/restaurant-test/reservations', 'edit', 'edit'),
    ('/restaurant-test/inventory', 'edit', 'view'),
    ('/restaurant-test/google', 'edit', 'none'),
    ('/restaurant-test/menu', 'edit', 'view'),
    ('/restaurant-test/tables', 'edit', 'view'),
    ('/restaurant-test/line-followup', 'edit', 'none')
), eligible AS (
  SELECT id, permission_keys AS edit_keys, COALESCE(view_permission_keys, '[]') AS view_keys,
    CASE WHEN access_level='read_only' THEN 'view_only' ELSE role_bundle END AS bundle
  FROM staff_members
  WHERE role='staff'
    AND (role_bundle IN ('operations','reception','view_only')
      OR (role_bundle IS NULL AND access_level='read_only'))
    -- 不正JSONは破棄せず、対象を別途確認する。
    AND CASE WHEN json_valid(permission_keys) THEN json_type(permission_keys)='array' ELSE 0 END
    AND CASE WHEN json_valid(COALESCE(view_permission_keys,'[]')) THEN json_type(COALESCE(view_permission_keys,'[]'))='array' ELSE 0 END
), missing AS (
  SELECT e.id, d.key,
    CASE e.bundle WHEN 'operations' THEN d.operations_level
      WHEN 'reception' THEN d.reception_level ELSE 'view' END AS level
  FROM eligible e CROSS JOIN defaults d
  WHERE NOT EXISTS (SELECT 1 FROM json_each(e.edit_keys) WHERE value=d.key)
    AND NOT EXISTS (SELECT 1 FROM json_each(e.view_keys) WHERE value=d.key)
), changed AS (
  SELECT e.id,
    (SELECT json_group_array(value) FROM (
      SELECT value FROM json_each(e.edit_keys)
      UNION ALL SELECT key FROM missing m WHERE m.id=e.id AND m.level='edit'
    )) AS edit_keys,
    (SELECT json_group_array(value) FROM (
      SELECT value FROM json_each(e.view_keys)
      UNION ALL SELECT key FROM missing m WHERE m.id=e.id AND m.level='view'
    )) AS view_keys
  FROM eligible e
  WHERE EXISTS (SELECT 1 FROM missing m WHERE m.id=e.id AND m.level IN ('edit','view'))
)
UPDATE staff_members
SET permission_keys=(SELECT edit_keys FROM changed WHERE changed.id=staff_members.id),
    view_permission_keys=(SELECT view_keys FROM changed WHERE changed.id=staff_members.id),
    policy_version=policy_version+1,
    updated_at=strftime('%Y-%m-%dT%H:%M:%f','now','+9 hours')
WHERE id IN (SELECT id FROM changed);
