-- 読み取り専用：適用予定人数と、飲食6項目だけの匿名の変更例を返す。
-- 個人のID・氏名・メール・店舗・ほかの機能の鍵は返さない。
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
, preview AS (
  SELECT e.bundle, s.role_bundle, s.access_level,
    e.edit_keys AS before_edit, e.view_keys AS before_view,
    COALESCE(c.edit_keys,e.edit_keys) AS after_edit,
    COALESCE(c.view_keys,e.view_keys) AS after_view,
    c.id IS NOT NULL AS will_change
  FROM eligible e JOIN staff_members s ON s.id=e.id
  LEFT JOIN changed c ON c.id=e.id
)
SELECT
  (SELECT COUNT(*) FROM preview WHERE will_change) AS target_staff_count,
  (SELECT COUNT(*) FROM preview WHERE will_change) AS target_row_count,
  (SELECT COUNT(*) FROM preview WHERE NOT will_change) AS unchanged_eligible_count,
  (SELECT COUNT(*) FROM staff_members
    WHERE role='staff'
      AND (role_bundle IN ('operations','reception','view_only') OR (role_bundle IS NULL AND access_level='read_only'))
      AND NOT (CASE WHEN json_valid(permission_keys) THEN json_type(permission_keys)='array' ELSE 0 END
        AND CASE WHEN json_valid(COALESCE(view_permission_keys,'[]')) THEN json_type(COALESCE(view_permission_keys,'[]'))='array' ELSE 0 END)
  ) AS invalid_json_count,
  (SELECT json_group_array(json_object('role_bundle',role_bundle,'access_level',access_level,'eligible_count',eligible_count,'target_count',target_count))
    FROM (SELECT role_bundle,access_level,COUNT(*) AS eligible_count,SUM(will_change) AS target_count
      FROM preview GROUP BY role_bundle,access_level ORDER BY role_bundle,access_level)
  ) AS counts_by_role,
  (SELECT json_group_array(json_object('role_bundle',role_bundle,'access_level',access_level,
    'before_edit',json(before_edit),'before_view',json(before_view),'after_edit',json(after_edit),'after_view',json(after_view),'will_change',will_change))
    FROM (
      SELECT DISTINCT role_bundle,access_level,
        (SELECT json_group_array(value) FROM json_each(p.before_edit) WHERE value IN (SELECT key FROM defaults)) AS before_edit,
        (SELECT json_group_array(value) FROM json_each(p.before_view) WHERE value IN (SELECT key FROM defaults)) AS before_view,
        (SELECT json_group_array(value) FROM json_each(p.after_edit) WHERE value IN (SELECT key FROM defaults)) AS after_edit,
        (SELECT json_group_array(value) FROM json_each(p.after_view) WHERE value IN (SELECT key FROM defaults)) AS after_view,
        will_change
      FROM preview p ORDER BY role_bundle,access_level,before_edit,before_view LIMIT 20
    )
  ) AS anonymous_examples;
