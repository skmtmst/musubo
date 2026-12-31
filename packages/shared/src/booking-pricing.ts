import { COVERED_YEARS, isJapaneseHoliday } from './japanese-holidays.js';

interface RoomPriceInput {
  priceMode: 'fixed' | 'free' | 'inquiry';
  menuBasePrice: number;
  staffOverridePrice?: number | null;
}

export function resolveHotelRoomBasePrice(input: RoomPriceInput): number {
  return input.staffOverridePrice ?? (input.priceMode === 'fixed' ? input.menuBasePrice : 0);
}

export function resolveHotelDailyUnitPrice(input: RoomPriceInput & {
  dailyOverridePrice?: number | null; isVirtualSlot: boolean;
}): number {
  const daily = input.priceMode === 'fixed' && !input.isVirtualSlot ? input.dailyOverridePrice : null;
  return daily ?? resolveHotelRoomBasePrice(input);
}

export function calculateHotelBookingTotalPrice(input: {
  unitPrice: number; nominated: boolean; isVirtualOmakase: boolean;
  nominationFee: number; addonPrices: readonly number[];
}): number {
  return input.unitPrice + (input.nominated && !input.isVirtualOmakase ? input.nominationFee : 0)
    + input.addonPrices.reduce((sum, price) => sum + price, 0);
}

export function applyBulkRateRule(input: {
  roomBasePrice: number; mode: 'fixed' | 'add' | 'percent'; value: number;
}): number {
  if (!Number.isFinite(input.value) || (input.mode !== 'percent' && !Number.isInteger(input.value))) {
    throw new RangeError('Invalid bulk rate value');
  }
  const price = input.mode === 'fixed' ? input.value
    : input.mode === 'add' ? input.roomBasePrice + input.value
      : Math.round(input.roomBasePrice * (100 + input.value) / 100);
  return Math.max(0, Math.min(100_000_000, price));
}

export function classifyHotelRateDay(isoDate: string): {
  kind: 'special' | 'weekend' | 'sunday' | 'weekday';
  label: '特別日' | '土曜' | '日曜' | '平日';
  holidayUncovered: boolean;
} {
  const day = new Date(isoDate + 'T00:00:00Z');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(isoDate) || !Number.isFinite(day.getTime())
    || day.getUTCFullYear() !== Number(isoDate.slice(0, 4))
    || day.getUTCMonth() + 1 !== Number(isoDate.slice(5, 7))
    || day.getUTCDate() !== Number(isoDate.slice(8, 10))) {
    throw new RangeError('Invalid hotel rate date');
  }
  const year = day.getUTCFullYear();
  const covered = year >= COVERED_YEARS.from && year <= COVERED_YEARS.to;
  const holiday = (date: Date) => {
    // 時刻ではなく暦日ラベルを比較する。前後日も同じUTC零時で保持する。
    const key = [String(date.getUTCFullYear()), String(date.getUTCMonth() + 1).padStart(2, '0'),
      String(date.getUTCDate()).padStart(2, '0')].join('-');
    return date.getUTCFullYear() >= COVERED_YEARS.from
      && date.getUTCFullYear() <= COVERED_YEARS.to && isJapaneseHoliday(key);
  };
  const previous = new Date(day.getTime() - 86_400_000);
  const next = new Date(day.getTime() + 86_400_000);
  const special = holiday(day) || ((holiday(previous) || previous.getUTCDay() === 0)
    && (holiday(next) || next.getUTCDay() === 0));
  const kind = special ? 'special' : day.getUTCDay() === 6 ? 'weekend'
    : day.getUTCDay() === 0 ? 'sunday' : 'weekday';
  const labels = { special: '特別日', weekend: '土曜', sunday: '日曜', weekday: '平日' } as const;
  return { kind, label: labels[kind], holidayUncovered: !covered };
}
