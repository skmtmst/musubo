import { expect, it } from 'vitest';
import { withDisplayReadCache } from '@line-crm/db/src/display-read-cache.js';
import { createStyleScheduleFixture } from '../test-utils/style-schedule-fixture.js';
import { restaurantRotationRange } from './restaurant-rotation.js';
import { rotationReadBatch } from './restaurant-rotation-read-batch.js';

it('複数店舗と複数日の回転率をまとめても結果を保つ', async () => {
  const fixture = createStyleScheduleFixture();
  try {
    fixture.raw.exec("UPDATE rt_stores SET timezone='UTC' WHERE id='other-store'");
    const dates = Array.from({ length: 31 }, (_, i) => `2026-11-${String(i + 1).padStart(2, '0')}`);
    dates[30] = '2026-12-01';
    const stores = ['store', 'other-store'];
    const now = Date.parse('2026-11-15T03:00:00Z');
    const baseline = await withDisplayReadCache(fixture.db, async db => {
      const result = [];
      for (const store of stores) result.push(await restaurantRotationRange(db, store, dates, now));
      return result;
    });
    const grouped = await withDisplayReadCache(fixture.db, async db => {
      const reader = rotationReadBatch(db);
      return Promise.all(stores.map(store => restaurantRotationRange(reader, store, dates, now)));
    });
    expect(grouped).toEqual(baseline);
    expect(grouped.map(rows => rows.length)).toEqual([31, 31]);
  } finally { fixture.raw.close(); }
});
