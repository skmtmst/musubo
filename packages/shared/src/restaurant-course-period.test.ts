import { describe, expect, it } from 'vitest';
import { restaurantCourseServesIn, restaurantServicePeriodOfPart } from './restaurant-customer-booking.js';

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
  it('3つの部は最後の部だけディナー', () => {
    const m = { opensAt: '07:00', closesAt: '10:00' };
    expect(restaurantServicePeriodOfPart([m, lunch, dinner], m)).toBe('lunch');
    expect(restaurantServicePeriodOfPart([m, lunch, dinner], dinner)).toBe('dinner');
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
