import { expect, it } from 'vitest';
import { jstMonthRange } from '../src/affiliate-offers.js';

it.each([
  ['2026-12-31T23:59:59+09:00', '2026-12-01', '2027-01-01'],
  ['2026-02-28T23:59:59+09:00', '2026-02-01', '2026-03-01'],
  ['2028-02-29T23:59:59+09:00', '2028-02-01', '2028-03-01'],
  ['2026-04-30T23:59:59+09:00', '2026-04-01', '2026-05-01'],
])('月末の成果を含め翌月の開始を除く: %s', (at, start, end) => {
  const range = jstMonthRange(at);
  expect(Date.parse(range.start)).toBe(Date.parse(start + 'T00:00:00+09:00'));
  expect(Date.parse(range.end)).toBe(Date.parse(end + 'T00:00:00+09:00'));
  expect(Date.parse(at)).toBeLessThan(Date.parse(range.end));
});

it('月末日の2件で月次上限に達し、前月と翌月の成果は含めない', async () => {
  const { default: Database } = await import('better-sqlite3');
  const { asD1 } = await import('./d1-test-helper.js');
  const { getOfferCapStatus } = await import('../src/affiliate-offers.js');
  const sqlite = new Database(':memory:');
  try {
    sqlite.exec(`
      CREATE TABLE affiliate_offer_versions (offer_id TEXT, version_number INTEGER, cap_total INTEGER, cap_monthly_per_affiliate INTEGER);
      CREATE TABLE affiliate_links (ref_code TEXT, offer_id TEXT);
      CREATE TABLE conversion_events (attributed_ref_code TEXT, affiliate_id TEXT, created_at TEXT);
      INSERT INTO affiliate_offer_versions VALUES ('offer',1,NULL,2);
      INSERT INTO affiliate_links VALUES ('ref','offer');
      INSERT INTO conversion_events VALUES
        ('ref','affiliate','2026-12-01T00:00:00+09:00'),
        ('ref','affiliate','2026-12-31T23:59:59.999+09:00'),
        ('ref','affiliate','2027-01-01T00:00:00+09:00'),
        ('ref','affiliate','2026-11-30T23:59:59.999+09:00');
    `);
    expect(await getOfferCapStatus(asD1(sqlite), 'offer', {affiliateId:'affiliate', at:'2026-12-31T23:59:59.999+09:00'}))
      .toMatchObject({capped:true,monthlyUsed:2,monthlyRemaining:0,totalUsed:4});
  } finally { sqlite.close(); }
});
