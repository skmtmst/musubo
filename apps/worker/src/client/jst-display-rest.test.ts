// @vitest-environment happy-dom
import { afterAll, describe, expect, test } from 'vitest';
import { formatJp } from './webinar/main.js';
import { displayDate } from './nen-member/main.js';

const instant = '2026-12-11T15:30:00Z';
const originalZone = process.env.TZ;
afterAll(() => { if (originalZone === undefined) delete process.env.TZ; else process.env.TZ = originalZone; });

describe.each(['Asia/Bangkok', 'UTC', 'America/Los_Angeles', 'Asia/Tokyo'])('端末 %s のお客さま画面', (zone) => {
  test('前提：端末の時間帯が切り替わっている', () => {
    process.env.TZ = zone;
    expect(Intl.DateTimeFormat().resolvedOptions().timeZone).toBe(zone);
    if (zone === 'Asia/Bangkok') expect(new Date(instant).getHours()).toBe(22);
  });
  test('ウェビナー開始の月日・曜日・時刻を日本時間で出す', () => {
    process.env.TZ = zone;
    expect(formatJp(Date.parse(instant) / 1000)).toBe('12/12(土) 00:30');
    expect(formatJp(Date.parse('2026-12-31T15:30:00Z') / 1000)).toBe('01/01(金) 00:30');
  });
  test('会員の時間帯なしの日時は従来の日本時間として読み、日付だけの値は変えない', () => {
    process.env.TZ = zone;
    expect(displayDate('2026-12-12T23:30:00')).toBe('2026/12/12');
    expect(displayDate('2026-12-12 00:30:00')).toBe('2026/12/12');
    expect(displayDate('2026-12-12')).toBe('2026-12-12');
    expect(displayDate(null)).toBe('');
    expect(displayDate('not-a-date')).toBe('not-a-date');
  });
  test('会員の日時付きの日付を日本時間で出す', () => {
    process.env.TZ = zone;
    expect(displayDate(instant)).toBe('2026/12/12');
    expect(displayDate('2026-12-12T00:30:00+09:00')).toBe('2026/12/12');
    expect(displayDate('2026-12-31T15:30:00Z')).toBe('2027/1/1');
  });
});
