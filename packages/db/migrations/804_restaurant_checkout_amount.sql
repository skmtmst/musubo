-- 適用は個別承認後。税込・整数円。過去の不明金額を0円で補充しない。
-- 取消済みの退店にも当時の金額を残し、再退店は新しい監査行へ保存する。
ALTER TABLE rt_reservation_departures ADD COLUMN checkout_amount INTEGER
  CHECK (checkout_amount IS NULL OR (typeof(checkout_amount) = 'integer' AND checkout_amount BETWEEN 0 AND 100000000));
