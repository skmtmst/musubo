-- 適用は個別承認後。既存行は書き換えず NULL のまま保つ。
-- 経路（source）は既存の制約（manual 等）を保ったまま、予約を入れた入口（other 等）を記録する。
ALTER TABLE rt_reservations ADD COLUMN entry_point TEXT
  CHECK (entry_point IS NULL OR (typeof(entry_point) = 'text' AND length(entry_point) BETWEEN 1 AND 100));
