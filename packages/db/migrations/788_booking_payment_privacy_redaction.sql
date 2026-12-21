-- 顧客削除後の遅延通知と再連結で、削除した自由記述や領収書を復元しない。
ALTER TABLE booking_payments ADD COLUMN customer_redacted_at TEXT;
-- 匿名化済みの予約監査を識別する。保存期限・自動削除は未決定で別PR。
ALTER TABLE booking_audit_logs ADD COLUMN customer_redacted_at TEXT;
