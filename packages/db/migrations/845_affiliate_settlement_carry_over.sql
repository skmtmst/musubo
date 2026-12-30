-- One reversal may be deducted over several settlements. A line of zero or
-- more is still written once across all settlements; a negative line is
-- written once per settlement.
-- Index changes only: no table rebuild and no row rewrite. The previous index
-- was stricter, so existing rows always satisfy the new one. Apply this before
-- the Worker that writes a second deduction line; older Workers keep working.
DROP INDEX idx_affiliate_settlement_lines_entry;
CREATE UNIQUE INDEX idx_affiliate_settlement_lines_entry
  ON affiliate_settlement_lines(entry_id, CASE WHEN amount_minor >= 0 THEN '' ELSE settlement_id END)
  WHERE entry_id IS NOT NULL;
CREATE INDEX idx_affiliate_settlement_lines_settlement
  ON affiliate_settlement_lines(settlement_id);
