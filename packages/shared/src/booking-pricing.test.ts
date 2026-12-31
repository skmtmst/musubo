import { describe, expect, test } from 'vitest';
import {
  resolveHotelRoomBasePrice, resolveHotelDailyUnitPrice, calculateHotelBookingTotalPrice,
  applyBulkRateRule, classifyHotelRateDay,
} from './index.js';

describe('ホテルの開始日料金', () => {
  const base = { priceMode: 'fixed' as const, menuBasePrice: 10000, isVirtualSlot: false };
  test('日別、部屋別、基本額の順で0円も優先する', () => {
    expect(resolveHotelDailyUnitPrice({ ...base, dailyOverridePrice: 15000, staffOverridePrice: 12000 })).toBe(15000);
    expect(resolveHotelDailyUnitPrice({ ...base, staffOverridePrice: 12000 })).toBe(12000);
    expect(resolveHotelDailyUnitPrice(base)).toBe(10000);
    expect(resolveHotelDailyUnitPrice({ ...base, dailyOverridePrice: 0 })).toBe(0);
    expect(resolveHotelDailyUnitPrice({ ...base, dailyOverridePrice: 15000, isVirtualSlot: true })).toBe(10000);
    expect(calculateHotelBookingTotalPrice({
      unitPrice: 15000, nominated: true, isVirtualOmakase: false, nominationFee: 1000, addonPrices: [2200, 300],
    })).toBe(18500);
    expect(calculateHotelBookingTotalPrice({
      unitPrice: 10000, nominated: true, isVirtualOmakase: true, nominationFee: 1000, addonPrices: [],
    })).toBe(10000);
  });
  test.each(['free', 'inquiry'] as const)('%sでも有料追加・部屋別料金・指定料を維持する', (priceMode) => {
    const input = { ...base, priceMode, dailyOverridePrice: 19000 };
    expect(resolveHotelRoomBasePrice(input)).toBe(0);
    expect(resolveHotelDailyUnitPrice(input)).toBe(0);
    expect(calculateHotelBookingTotalPrice({
      unitPrice: resolveHotelDailyUnitPrice(input), nominated: false,
      isVirtualOmakase: false, nominationFee: 1000, addonPrices: [2200],
    })).toBe(2200);
    expect(resolveHotelRoomBasePrice({ ...input, staffOverridePrice: 5000 })).toBe(5000);
    expect(calculateHotelBookingTotalPrice({
      unitPrice: resolveHotelDailyUnitPrice({ ...input, staffOverridePrice: 5000 }),
      nominated: true, isVirtualOmakase: false, nominationFee: 1000, addonPrices: [2200],
    })).toBe(8200);
  });
  test('一括変更は部屋基本額基準で再適用しても増えず、四捨五入と上下限を守る', () => {
    const add = { roomBasePrice: 10001, mode: 'add' as const, value: 2000 };
    expect(applyBulkRateRule(add)).toBe(12001);
    expect(applyBulkRateRule(add)).toBe(12001);
    expect(applyBulkRateRule({ ...add, mode: 'fixed', value: 9000 })).toBe(9000);
    expect(applyBulkRateRule({ ...add, mode: 'percent', value: 50 })).toBe(15002);
    for (const mode of ['fixed', 'add', 'percent'] as const) {
      expect(applyBulkRateRule({ roomBasePrice: 100, mode, value: -1000 })).toBe(0);
      expect(applyBulkRateRule({ roomBasePrice: 100000000, mode, value: 200000000 })).toBe(100000000);
    }
  });
  test.each([
    ['2027-06-01', 'weekday', '平日'],
    ['2027-06-05', 'weekend', '土曜'],
    ['2027-06-06', 'sunday', '日曜'],
    ['2027-01-01', 'special', '特別日'],
    ['2027-03-22', 'special', '特別日'],
    ['2026-09-22', 'special', '特別日'],
    ['2025-09-22', 'special', '特別日'],
    ['2025-05-03', 'special', '特別日'],
  ])('%sの日区分を返す', (date, kind, label) => {
    expect(classifyHotelRateDay(date)).toEqual({ kind, label, holidayUncovered: false });
  });
  test('不正な一括変更値を拒み、割合の小数と丸めは維持する', () => {
    for (const mode of ['fixed', 'add', 'percent'] as const) {
      for (const value of [NaN, Infinity, -Infinity, ...(mode === 'percent' ? [] : [1000.5, -0.5])]) {
        expect(() => applyBulkRateRule({ roomBasePrice: 10001, mode, value })).toThrow(RangeError);
      }
    }
    expect(applyBulkRateRule({ roomBasePrice: 10001, mode: 'percent', value: 0.5 })).toBe(10051);
  });
  test.each(['2027-02-30', '2027-02-29', '2027-04-31', '2027-13-01', '2027-00-01',
    '2027-01-00', '2027-1-01', 'invalid', ''])('不正な日付 %s を拒む', (date) => {
    expect(() => classifyHotelRateDay(date)).toThrow(RangeError);
  });
  test('うるう日は受け付ける', () => {
    expect(classifyHotelRateDay('2024-02-29').kind).toBe('weekday');
  });
  test('祝日表の上限を超えた年を通知する', () => {
    expect(classifyHotelRateDay('2028-06-01').holidayUncovered).toBe(true);
  });
});
