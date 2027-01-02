import { expect, it } from 'vitest';
import { restaurantInitialOptions, restaurantLinkPath } from './restaurant-initial.js';

it.each(['', 'guestCount=0', 'guestCount=101', 'guestCount=NaN', 'guestCount=1.5'])('人数未指定・不正値では空きの先読みを依頼しない（%s）', query => {
  const options = restaurantInitialOptions(new URLSearchParams(query));
  expect(options.guestCount).toBe(0);
  expect(restaurantLinkPath('store', options)).toBe('/api/liff/restaurant/link/store');
});
it.each([1, 2, 100])('人数付きリンクは選んだ%s名を保つ', guests => {
  const options = restaurantInitialOptions(new URLSearchParams({ guestCount: String(guests) }));
  expect(options.guestCount).toBe(guests);
  expect(new URL(restaurantLinkPath('store', options), 'https://example.test').searchParams.get('guestCount')).toBe(String(guests));
});
it('自分の予約の入口は人数がなくても一覧を先読みする', () => {
  const options = restaurantInitialOptions(new URLSearchParams('view=mine'));
  expect(new URL(restaurantLinkPath('store', options), 'https://example.test').searchParams.get('mineOnly')).toBe('1');
});
