/**
 * 祝日法の規則から計算した日付が、内閣府の公開表と一致することを確かめる。
 * 2024〜2027年は共有の CSV 写しの全日、2027年は令和9年の17日を使う。
 * 出典: https://www8.cao.go.jp/chosei/shukujitsu/gaiyou.html （2026-09-28取得）
 */
import { describe, expect, it } from 'vitest';
import { isJapaneseHoliday } from '@line-crm/shared';
import { holidaysOfYear, upcomingHolidays } from './jp-holidays.js';

const datesOf = (year: number): Set<string> =>
  new Set(holidaysOfYear(year).map((h) => h.date));

describe('R253 計算の祝日は内閣府の公開表と一致する', () => {
  it('2024〜2027年は共有の祝日表（内閣府CSVの写し）と全日一致する', () => {
    for (let year = 2024; year <= 2027; year++) {
      const computed = datesOf(year);
      const day = new Date(Date.UTC(year, 0, 1));
      while (day.getUTCFullYear() === year) {
        const iso = day.toISOString().slice(0, 10);
        expect(computed.has(iso), `${iso} の判定が表と違います`).toBe(isJapaneseHoliday(iso));
        day.setUTCDate(day.getUTCDate() + 1);
      }
    }
  });

  it('2027年は内閣府掲載の17日と一致する', () => {
    expect([...datesOf(2027)].sort()).toEqual(
      [
        '2027-01-01', // 元日（金）
        '2027-01-11', // 成人の日
        '2027-02-11', // 建国記念の日
        '2027-02-23', // 天皇誕生日（火）
        '2027-03-21', // 春分の日（日）
        '2027-03-22', // 振替休日
        '2027-04-29', // 昭和の日
        '2027-05-03', // 憲法記念日
        '2027-05-04', // みどりの日
        '2027-05-05', // こどもの日
        '2027-07-19', // 海の日
        '2027-08-11', // 山の日
        '2027-09-20', // 敬老の日
        '2027-09-23', // 秋分の日
        '2027-10-11', // スポーツの日
        '2027-11-03', // 文化の日
        '2027-11-23', // 勤労感謝の日
      ].sort(),
    );
  });

  it('2027年の国民の休日に当たらない平日を祝日にしない（9/21・9/22）', () => {
    const computed = datesOf(2027);
    // 9/20（祝）・9/23（祝）に挟まれるが、前後どちらかが平日のため休日にならない。
    expect(computed.has('2027-09-21')).toBe(false);
    expect(computed.has('2027-09-22')).toBe(false);
  });
});

describe('祝日の期間指定', () => {
  it.each([['2026-12-31', 366, '2028-01-01'], ['2028-01-01', 366, '2029-01-01'], ['2027-04-01', 30, '2027-05-01']] as const)('%sから%d日以内のすべての年を含む', (from, days, to) => {
    const expected = [];
    for (let year = Number(from.slice(0, 4)); year <= Number(to.slice(0, 4)); year++) {
      expected.push(...holidaysOfYear(year).filter(h => h.date >= from && h.date <= to));
    }
    expect(upcomingHolidays(from, days)).toEqual(expected);
  });
});
