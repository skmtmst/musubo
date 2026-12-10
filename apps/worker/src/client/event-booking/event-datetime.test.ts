import { afterAll, describe, expect, test } from 'vitest';
import {
  EVENT_TIME_ZONE,
  formatEventDate,
  formatEventDateTime,
  formatEventTime,
  parseEventInstant,
} from './event-datetime.js';

/*
 * イベントの日時は端末の時間帯に左右されず、日本時間で書く。
 * 日本・タイ・世界時（CI）・時差がマイナスの地域の端末で、同じ文字になることを確かめる。
 */
const originalTimeZone = process.env.TZ;
afterAll(() => {
  if (originalTimeZone === undefined) delete process.env.TZ;
  else process.env.TZ = originalTimeZone;
});

// 日本時間 2026-12-12（土）00:30〜01:30 の回。
const STARTS_AT = '2026-12-11T15:30:00.000Z';
const ENDS_AT = '2026-12-11T16:30:00.000Z';

const DEVICES = [
  { timeZone: 'Asia/Bangkok', offset: -420 },
  { timeZone: 'UTC', offset: 0 },
  { timeZone: 'America/Los_Angeles', offset: 480 },
  { timeZone: 'Asia/Tokyo', offset: -540 },
] as const;

test('イベントの時間帯は日本時間に固定する', () => {
  expect(EVENT_TIME_ZONE).toBe('Asia/Tokyo');
});

describe.each(DEVICES)('端末の時間帯が $timeZone', ({ timeZone, offset }) => {
  test('前提：端末の時間帯が切り替わっている', () => {
    process.env.TZ = timeZone;
    expect(Intl.DateTimeFormat().resolvedOptions().timeZone).toBe(timeZone);
    expect(new Date(STARTS_AT).getTimezoneOffset()).toBe(offset);
  });

  test('開始・日付・時刻を日本時間で書く（日本の 00:30 は前日にしない）', () => {
    process.env.TZ = timeZone;
    expect(formatEventDateTime(STARTS_AT)).toBe('2026/12/12(土) 00:30');
    expect(formatEventDate(STARTS_AT)).toBe('2026/12/12(土)');
    expect(formatEventTime(STARTS_AT)).toBe('00:30');
    expect(formatEventTime(ENDS_AT)).toBe('01:30');
  });

  test('日本時間で年が変わる回は、新しい年の日付で書く', () => {
    process.env.TZ = timeZone;
    expect(formatEventDateTime('2026-12-31T15:30:00Z')).toBe('2027/01/01(金) 00:30');
  });

  test('オフセットの無い世界時（SQLite）と日本時間のオフセット付きも同じ瞬間として書く', () => {
    process.env.TZ = timeZone;
    expect(formatEventDateTime('2026-12-11 15:30:00')).toBe('2026/12/12(土) 00:30');
    expect(formatEventDateTime('2026-12-11T15:30:00')).toBe('2026/12/12(土) 00:30');
    expect(formatEventDateTime('2026-12-12T00:30:00+09:00')).toBe('2026/12/12(土) 00:30');
    expect(parseEventInstant('2026-12-11 15:30:00')?.toISOString()).toBe(STARTS_AT);
  });
});

test('読めない値は「Invalid Date」を出さず、空の印か渡した代わりの文字にする', () => {
  expect(formatEventDateTime('not-a-date')).toBe('—');
  expect(formatEventDateTime(null)).toBe('—');
  expect(formatEventDateTime(undefined)).toBe('—');
  expect(formatEventDateTime('  ')).toBe('—');
  expect(formatEventDate('not-a-date')).toBe('—');
  expect(formatEventTime('not-a-date')).toBe('—');
  expect(formatEventDateTime('not-a-date', '')).toBe('');
  expect(parseEventInstant('not-a-date')).toBeNull();
});
