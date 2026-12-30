-- 月払いの請求を1件にまとめた時の、毎月の追加の料金（統括・友だち・連携）の額。
-- 代理店報酬の「基本料金だけ」を、まとめた請求からも正しく出すために使う。まとめていない請求は NULL のまま。
ALTER TABLE billing_invoices ADD COLUMN options_yen INTEGER;
