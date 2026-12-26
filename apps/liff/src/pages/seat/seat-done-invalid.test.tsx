// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import type { RestaurantCustomerBooking } from '@line-crm/shared';
import SeatDone from './seat-done.js';

const booking = { id: 'b', startsAt: '2099-10-20T01:00:00Z', guestCount: 2, status: 'confirmed' } as RestaurantCustomerBooking;
afterEach(cleanup);
it.each([
  ['知らない状態', { ...booking, status: 'unknown' }],
  ['不正な日時', { ...booking, startsAt: 'invalid' }],
])('%sなら受付の成功を表示せず確認を案内する', (_kind, value) => {
  render(<SeatDone booking={value} storeName="お店" timeZone="Asia/Tokyo" cancelDeadlineMinutesBefore={60} changed={false} />);
  expect(screen.getByText('予約の状態を確認してください')).toBeTruthy();
  expect(screen.queryByText('ご予約を受け付けました')).toBeNull();
});

it('受け付けた予約の内容は共通の Card（枠・影・角丸の標準）の中に出し、画面側で枠を手書きしない', () => {
  render(<SeatDone booking={booking} storeName="お店" timeZone="Asia/Tokyo" cancelDeadlineMinutesBefore={60} changed={false} />);
  const list = document.querySelector('dl')!;
  expect(list.closest('[data-liff-card]')).toBeTruthy();
  expect(list.className).not.toMatch(/outline|rounded|shadow|border/);
});

it('コースの予約は税込の合計を出し、料金が分からない予約と席のみは出さない', () => {
  const shared = { storeName: 'お店', timeZone: 'Asia/Tokyo', cancelDeadlineMinutesBefore: 60, changed: false };
  const course = { ...booking, courseId: 'c', courseName: '季節のコース' };
  const view = render(<SeatDone booking={course} coursePrice={4800} {...shared} />);
  expect(screen.getByText('9,600円（税込・2名）')).toBeTruthy();
  view.rerender(<SeatDone booking={course} coursePrice={null} {...shared} />);
  expect(screen.queryByText('合計')).toBeNull();
  view.rerender(<SeatDone booking={booking} coursePrice={4800} {...shared} />);
  expect(screen.queryByText('合計')).toBeNull();
});

it.each(['pending', 'confirmed'] as const)('%sでもカード内の複数名コース合計は1回だけ表示する', (status) => {
  render(<SeatDone booking={{ ...booking, status, guestCount: 5, courseName: '季節のコース' } as RestaurantCustomerBooking} coursePrice={4800} storeName="お店" timeZone="Asia/Tokyo" cancelDeadlineMinutesBefore={60} changed={false} />);
  expect(screen.getAllByText('合計')).toHaveLength(1);
  expect(screen.getAllByText('24,000円（税込・5名）')).toHaveLength(1);
  expect(document.querySelector('dl')!.closest('[data-liff-card]')).toBeTruthy();
});

it('空き待ちは予約成功やコース合計を表示せず状態確認へ案内する', () => {
  render(<SeatDone booking={{ ...booking, status: 'waiting', courseName: '季節のコース' } as unknown as RestaurantCustomerBooking} coursePrice={4800} storeName="お店" timeZone="Asia/Tokyo" cancelDeadlineMinutesBefore={60} changed={false} />);
  expect(screen.getByText('予約の状態を確認してください')).toBeTruthy();
  expect(screen.queryByText('合計')).toBeNull();
});

it('アレルギーの答えは、長くても省略せずに全部見せる', () => {
  const allergies = ['卵', '乳', '小麦', 'えび', 'かに'].map((value) => ({ kind: 'option' as const, value }));
  render(<SeatDone booking={{ ...booking, allergies: [...allergies, { kind: 'other', value: 'キウイフルーツ' }] } as RestaurantCustomerBooking} allergyLabel="アレルギー" storeName="お店" timeZone="Asia/Tokyo" cancelDeadlineMinutesBefore={60} changed={false} />);
  const answer = screen.getByText('アレルギー').nextElementSibling as HTMLElement;
  expect(answer.textContent).toContain('卵');
  expect(answer.textContent).toContain('キウイフルーツ');
  expect(answer.className).toContain('break-words');
  expect(answer.className).not.toContain('truncate');
  expect((screen.getByText('お店', { selector: 'dt' }).nextElementSibling as HTMLElement).className).toContain('truncate');
});
