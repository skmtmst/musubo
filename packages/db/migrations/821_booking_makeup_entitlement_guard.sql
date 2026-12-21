-- Only the makeup/return boundary is guarded. No table rebuild or existing-row update.
-- 820 guards consumed_at for customer deletion; these triggers neither replace it nor write consumed_at.
CREATE TRIGGER event_entitlement_makeup_insert_guard
BEFORE INSERT ON event_booking_entitlement_uses
WHEN NEW.makeup_credit_id IS NOT NULL AND (NEW.consumed_at IS NULL OR NEW.returned_at IS NOT NULL)
BEGIN SELECT RAISE(ABORT,'makeup_entitlement_conflict'); END;

CREATE TRIGGER event_entitlement_makeup_update_guard
BEFORE UPDATE OF returned_at,makeup_credit_id ON event_booking_entitlement_uses
WHEN (NEW.makeup_credit_id IS NOT NULL AND (NEW.consumed_at IS NULL OR NEW.returned_at IS NOT NULL))
 OR (NEW.returned_at IS NOT NULL AND EXISTS(
  SELECT 1 FROM booking_makeup_credits WHERE source_event_booking_id IN(NEW.event_booking_id,NEW.event_booking_id_history)))
BEGIN SELECT RAISE(ABORT,'makeup_entitlement_conflict'); END;

-- Check the source use before insertion, including the interval before makeup_credit_id is linked.
CREATE TRIGGER booking_makeup_entitlement_insert_guard
BEFORE INSERT ON booking_makeup_credits
WHEN NEW.source_event_booking_id IS NOT NULL AND EXISTS(
 SELECT 1 FROM event_booking_entitlement_uses
 WHERE (event_booking_id=NEW.source_event_booking_id OR event_booking_id_history=NEW.source_event_booking_id)
 AND (consumed_at IS NULL OR returned_at IS NOT NULL))
BEGIN SELECT RAISE(ABORT,'makeup_entitlement_conflict'); END;

CREATE TRIGGER booking_makeup_entitlement_update_guard
BEFORE UPDATE OF source_event_booking_id ON booking_makeup_credits
WHEN NEW.source_event_booking_id IS NOT NULL AND EXISTS(
 SELECT 1 FROM event_booking_entitlement_uses
 WHERE (event_booking_id=NEW.source_event_booking_id OR event_booking_id_history=NEW.source_event_booking_id)
 AND (consumed_at IS NULL OR returned_at IS NOT NULL))
BEGIN SELECT RAISE(ABORT,'makeup_entitlement_conflict'); END;
