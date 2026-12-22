import { describe, expect, it } from 'vitest';
import { restaurantCourseServesAt, restaurantServicePeriodAt } from './restaurant-customer-booking.js';

describe('コースの出す時間帯（店の時刻で16:00からディナー）', () => {
  it('境目は店の時間帯で数える', () => {
    expect(restaurantServicePeriodAt('2027-10-01T06:59:00.000Z', 'Asia/Tokyo')).toBe('lunch');
    expect(restaurantServicePeriodAt('2027-10-01T07:00:00.000Z', 'Asia/Tokyo')).toBe('dinner');
    expect(restaurantServicePeriodAt('2027-10-01T07:00:00.000Z', 'UTC')).toBe('lunch');
  });
  it('時間帯の決まりが無いコース・席のみはいつでも出せる。知らない値は無視する', () => {
    expect(restaurantCourseServesAt(null, '2027-10-01T10:00:00.000Z', 'Asia/Tokyo')).toBe(true);
    expect(restaurantCourseServesAt({ servicePeriods: [] }, '2027-10-01T10:00:00.000Z', 'Asia/Tokyo')).toBe(true);
    expect(restaurantCourseServesAt({ servicePeriods: ['brunch'] }, '2027-10-01T10:00:00.000Z', 'Asia/Tokyo')).toBe(true);
    expect(restaurantCourseServesAt({ servicePeriods: ['lunch'] }, '2027-10-01T10:00:00.000Z', 'Asia/Tokyo')).toBe(false);
    expect(restaurantCourseServesAt({ servicePeriods: ['lunch', 'dinner'] }, '2027-10-01T10:00:00.000Z', 'Asia/Tokyo')).toBe(true);
  });
});
