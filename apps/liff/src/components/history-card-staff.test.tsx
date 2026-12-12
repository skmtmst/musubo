// @vitest-environment happy-dom
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { BookingHistoryItem } from '../lib/api.js';
import { CustomerStyleContext } from './customer-style-scope.js';
import HistoryCard from './history-card.js';

/** 予約の履歴の札（nWby5）に、予約した担当を出す。これから・これまでのどちらの札も同じ。 */
vi.mock('./online-meeting-card.js', () => ({ default: () => null }));
afterEach(cleanup);
const booking: BookingHistoryItem = { id: 'bk', menu_id: 'menu', staff_id: 'staff', menu_name: 'カット＋カラー', staff_name: '佐々木', profile_image_url: null, starts_at: '2099-10-20T01:00:00Z', status: 'confirmed', lock_version: 1 };

it('札のメニュー名の下に、予約した担当を出す', () => {
  render(<ul><HistoryCard booking={booking} /></ul>);
  const card = screen.getByRole('listitem');
  const staff = within(card).getByText('担当：佐々木');
  // 長い名前も1行に収めて省略し、全文は title で読めるようにする。
  expect(staff.getAttribute('title')).toBe('担当：佐々木');
  const menu = within(card).getByText('カット＋カラー');
  const status = within(card).getByText('確定');
  expect(menu.compareDocumentPosition(staff) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(staff.compareDocumentPosition(status) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});

it('これまでの予約（来店済み）の札にも担当を出す', () => {
  render(<ul><HistoryCard booking={{ ...booking, status: 'completed', starts_at: '2020-10-20T01:00:00Z' }} /></ul>);
  expect(screen.getByText('担当：佐々木')).toBeTruthy();
});

it('教室では担当を「講師」と呼ぶ', () => {
  render(<CustomerStyleContext.Provider value="lesson"><ul><HistoryCard booking={booking} /></ul></CustomerStyleContext.Provider>);
  expect(screen.getByText('講師：佐々木')).toBeTruthy();
});

it.each(['', '   ', null])('担当の名前が読めない札（%j）は、空の担当の行を出さない', (staffName) => {
  render(<ul><HistoryCard booking={{ ...booking, staff_name: staffName as unknown as string }} /></ul>);
  expect(screen.queryByText(/^担当：/)).toBeNull();
  expect(screen.getByText('カット＋カラー')).toBeTruthy();
});
