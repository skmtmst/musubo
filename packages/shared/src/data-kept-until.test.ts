import { describe, expect, it } from 'vitest';
import { dataKeptUntilJst } from './data-retention';

describe('dataKeptUntilJst', () => {
  it.each([
    ['2027-01-07T15:00:00.000Z', '2027-04-07'], // 日本時間 1/8 0:00
    ['2026-12-28T01:00:00.000Z', '2027-03-27'], // 日本時間 12/28 10:00
    ['2026-12-27T14:59:59.000Z', '2027-03-26'], // 日本時間 12/27 23:59
  ])('%s に終了すると %s まで丸1日残る', (endAt, expected) => {
    expect(dataKeptUntilJst(endAt)).toBe(expected);
  });
  it('時刻でない物は断る', () => expect(() => dataKeptUntilJst('')).toThrow(RangeError));
});
