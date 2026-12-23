-- Fence entitlement consumption while customer deletion is unresolved.
-- A failed/expired deletion lease is still unresolved: retryable must remain fenced.
-- Completed histories and deletions of individual form responses do not enter this index.
CREATE INDEX booking_entitlement_deletions ON operation_audit(friend_id)
WHERE target_kind='customer_deletion' AND action IN ('deleting','retryable')
  AND id='customer-delete:friend_data:'||friend_id;

-- SQLite short-circuits the empty partial-index EXISTS before opening entitlement rows.
-- Both immediate confirmation and later approval reach these NULL -> timestamp updates.
-- ABORT rolls back the enclosing booking statement (and D1 batch), including its balance/audit.
CREATE TRIGGER booking_entitlement_deletion_guard
BEFORE UPDATE OF consumed_at ON booking_entitlement_uses
WHEN OLD.consumed_at IS NULL AND NEW.consumed_at IS NOT NULL
  AND EXISTS(SELECT 1 FROM operation_audit INDEXED BY booking_entitlement_deletions
    WHERE target_kind='customer_deletion' AND action IN ('deleting','retryable')
      AND id='customer-delete:friend_data:'||friend_id)
BEGIN
  SELECT CASE WHEN EXISTS(
    SELECT 1 FROM booking_entitlements e JOIN operation_audit d INDEXED BY booking_entitlement_deletions ON d.friend_id=e.friend_id
    WHERE e.id=NEW.entitlement_id AND d.target_kind='customer_deletion' AND d.action IN ('deleting','retryable')
      AND d.id='customer-delete:friend_data:'||d.friend_id
  ) THEN RAISE(ABORT,'entitlement_unavailable') END; END;

CREATE TRIGGER event_entitlement_deletion_guard
BEFORE UPDATE OF consumed_at ON event_booking_entitlement_uses
WHEN OLD.consumed_at IS NULL AND NEW.consumed_at IS NOT NULL
  AND EXISTS(SELECT 1 FROM operation_audit INDEXED BY booking_entitlement_deletions
    WHERE target_kind='customer_deletion' AND action IN ('deleting','retryable')
      AND id='customer-delete:friend_data:'||friend_id)
BEGIN
  SELECT CASE WHEN EXISTS(
    SELECT 1 FROM booking_entitlements e JOIN operation_audit d INDEXED BY booking_entitlement_deletions ON d.friend_id=e.friend_id
    WHERE e.id=NEW.entitlement_id AND d.target_kind='customer_deletion' AND d.action IN ('deleting','retryable')
      AND d.id='customer-delete:friend_data:'||d.friend_id
  ) THEN RAISE(ABORT,'entitlement_unavailable') END; END;
