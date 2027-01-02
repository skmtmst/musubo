import { describe, expect, it } from 'vitest';
import { restaurantCourseServesIn, restaurantServicePeriodOfPart, validRestaurantDinnerFromMinute } from './restaurant-customer-booking.js';

const lunch = { opensAt: '11:00', closesAt: '15:00' }, dinner = { opensAt: '17:00', closesAt: '00:00' };
describe('ランチ／ディナーは店の営業時間の区切りで分ける', () => {
  it('間に休みがある部：遅く始まる部がディナー、前の部がランチ（並び順に左右されない）', () => {
    expect(restaurantServicePeriodOfPart([dinner, lunch], lunch)).toBe('lunch');
    expect(restaurantServicePeriodOfPart([dinner, lunch], dinner)).toBe('dinner');
  });
  it('店ごとに境目が違う：15:00 からの夜の部もディナー', () => {
    const early = { opensAt: '10:00', closesAt: '13:00' }, late = { opensAt: '15:00', closesAt: '21:00' };
    expect(restaurantServicePeriodOfPart([early, late], late)).toBe('dinner');
    expect(restaurantServicePeriodOfPart([early, late], early)).toBe('lunch');
  });
  it('区切りの無い日（通し営業・間の空かない部）は判定しない', () => {
    expect(restaurantServicePeriodOfPart([{ opensAt: '11:00', closesAt: '23:00' }], { opensAt: '11:00', closesAt: '23:00' })).toBeNull();
    const a = { opensAt: '11:00', closesAt: '15:00' }, b = { opensAt: '15:00', closesAt: '23:00' };
    expect(restaurantServicePeriodOfPart([a, b], b)).toBeNull();
  });
  it('昼・夜・深夜の3部：1つ目の部がランチ、夜も深夜もディナー（レビュー5）', () => {
    const l = { opensAt: '11:00', closesAt: '14:00' }, d = { opensAt: '17:00', closesAt: '21:00' }, bar = { opensAt: '22:00', closesAt: '02:00' };
    expect(restaurantServicePeriodOfPart([l, d, bar], l)).toBe('lunch');
    expect(restaurantServicePeriodOfPart([l, d, bar], d)).toBe('dinner');
    expect(restaurantServicePeriodOfPart([l, d, bar], bar)).toBe('dinner');
  });
  it('60分未満の休みは席の入れ替え：二部制のディナーは昼夜の区切りにしない', () => {
    const l = { opensAt: '11:00', closesAt: '14:00' }, first = { opensAt: '17:00', closesAt: '19:30' }, second = { opensAt: '20:00', closesAt: '22:30' };
    expect(restaurantServicePeriodOfPart([l, first, second], first)).toBe('dinner');
    expect(restaurantServicePeriodOfPart([l, first, second], second)).toBe('dinner');
    expect(restaurantServicePeriodOfPart([first, second], first)).toBe('dinner');
  });
});
describe('コースを枠に出せるか', () => {
  it('時間帯の無いコース・判定できない枠は止めない。知らない値は無視する', () => {
    expect(restaurantCourseServesIn(null, 'dinner')).toBe(true);
    expect(restaurantCourseServesIn({ servicePeriods: [] }, 'dinner')).toBe(true);
    expect(restaurantCourseServesIn({ servicePeriods: ['brunch'] }, 'dinner')).toBe(true);
    expect(restaurantCourseServesIn({ servicePeriods: ['lunch'] }, null)).toBe(true);
    expect(restaurantCourseServesIn({ servicePeriods: ['lunch'] }, 'dinner')).toBe(false);
    expect(restaurantCourseServesIn({ servicePeriods: ['lunch', 'dinner'] }, 'dinner')).toBe(true);
  });
});
describe('各部の始まりの時刻で分ける（15:00 より前＝ランチ、15:00 以降＝ディナー）', () => {
  it('2部制で夜の部が15:00開始ならディナー', () => {
    const noon = { opensAt: '10:00', closesAt: '13:00' }, evening = { opensAt: '15:00', closesAt: '21:00' };
    expect(restaurantServicePeriodOfPart([noon, evening], noon)).toBe('lunch');
    expect(restaurantServicePeriodOfPart([noon, evening], evening)).toBe('dinner');
  });
  it('3部制 朝・昼・夜：朝と昼がランチ、夜がディナー', () => {
    const m = { opensAt: '07:00', closesAt: '10:00' }, n = { opensAt: '11:00', closesAt: '14:00' }, e = { opensAt: '17:00', closesAt: '22:00' };
    expect(restaurantServicePeriodOfPart([m, n, e], m)).toBe('lunch');
    expect(restaurantServicePeriodOfPart([m, n, e], n)).toBe('lunch');
    expect(restaurantServicePeriodOfPart([m, n, e], e)).toBe('dinner');
  });
  it('どの部も同じ側にしか無い店：昼だけの2部は両方ランチ、夜だけの2部は両方ディナー', () => {
    const a = { opensAt: '10:00', closesAt: '12:00' }, b = { opensAt: '13:30', closesAt: '14:30' };
    expect(restaurantServicePeriodOfPart([a, b], a)).toBe('lunch');
    expect(restaurantServicePeriodOfPart([a, b], b)).toBe('lunch');
    const c = { opensAt: '17:00', closesAt: '19:00' }, d = { opensAt: '20:30', closesAt: '23:00' };
    expect(restaurantServicePeriodOfPart([c, d], c)).toBe('dinner');
    expect(restaurantServicePeriodOfPart([c, d], d)).toBe('dinner');
  });
});
describe('店が保存した境目', () => {
  const noon = { opensAt: '11:00', closesAt: '14:00' }, late = { opensAt: '16:30', closesAt: '22:00' }, allDay = { opensAt: '11:00', closesAt: '23:00' };
  it('区切りのある日は、部の始まりを店の境目と比べる', () => {
    expect(restaurantServicePeriodOfPart([noon, late], late)).toBe('dinner');
    expect(restaurantServicePeriodOfPart([noon, late], late, { dinnerFromMinute: 17 * 60, saved: true })).toBe('lunch');
  });
  it('通し営業は、保存したときだけ枠の始まりで分ける', () => {
    expect(restaurantServicePeriodOfPart([allDay], allDay, { dinnerFromMinute: 15 * 60, saved: false }, 19 * 60)).toBeNull();
    expect(restaurantServicePeriodOfPart([allDay], allDay, { dinnerFromMinute: 17 * 60 + 30, saved: true }, 17 * 60)).toBe('lunch');
    expect(restaurantServicePeriodOfPart([allDay], allDay, { dinnerFromMinute: 17 * 60 + 30, saved: true }, 17 * 60 + 30)).toBe('dinner');
    expect(restaurantServicePeriodOfPart([allDay], allDay, { dinnerFromMinute: 17 * 60 + 30, saved: true })).toBeNull();
  });
});
describe('選べるディナーの始まり', () => {
  it('10:00〜21:00 の30分刻みだけ', () => {
    expect([600, 900, 1050, 1260].every(validRestaurantDinnerFromMinute)).toBe(true);
    expect([570, 1290, 915, 900.5, '900', null].some(validRestaurantDinnerFromMinute)).toBe(false);
  });
});

it.each([
  ['11:00','14:00','lunch'], ['17:00','23:00','dinner'], ['17:00','02:00','dinner'],
  ['11:00','23:00',null], ['11:00','15:00','lunch'], ['15:00','22:00','dinner'],
] as const)('未保存の1部 %s〜%s は %s', (opensAt,closesAt,expected) => {
  const part={opensAt,closesAt};
  expect(restaurantServicePeriodOfPart([part],part)).toBe(expected);
  expect(restaurantServicePeriodOfPart([part],part,{dinnerFromMinute:900,saved:false},18*60)).toBe(expected);
});
