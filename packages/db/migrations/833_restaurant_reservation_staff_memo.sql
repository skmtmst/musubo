-- 店内メモ。お客さまのご要望（note）とは分けて持ち、お客さま向けの口では返さない。
ALTER TABLE rt_reservations ADD COLUMN staff_memo TEXT CHECK(staff_memo IS NULL OR (typeof(staff_memo) = 'text' AND length(staff_memo) <= 500));
