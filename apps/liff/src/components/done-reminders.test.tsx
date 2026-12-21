// @vitest-environment happy-dom
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import Done from './done.js';
const mocks = vi.hoisted(() => ({ reminders: vi.fn() }));
vi.mock('../lib/api.js', () => ({api:{bookingReminders:mocks.reminders}}));
vi.mock('./online-meeting-card.js', () => ({ default: () => null }));
afterEach(() => { cleanup(); mocks.reminders.mockReset(); });
function view(status='confirmed') { return render(<MemoryRouter><Done menuName="カット" slot={{date:'2999-01-12',start:'13:00'}} status={status} bookingId="b" /></MemoryRouter>); }
it('2時間前の実際の通知予定を出し、1時間前と約束しない', async () => {
  mocks.reminders.mockResolvedValue({timeZone:'Asia/Tokyo',reminders:[{scheduled_at:'2999-01-12T02:00:00Z'}]});
  view();
  await waitFor(() => expect(mocks.reminders).toHaveBeenCalledWith('b'));
  expect(await screen.findByText(/1月12日.*11:00.*LINE/)).toBeTruthy();
  expect(screen.queryByText(/1 時間前/)).toBeNull();
});
it('通知オフは予定なし、読めないときは未取得を区別する', async () => {
  mocks.reminders.mockResolvedValue({timeZone:'Asia/Tokyo',reminders:[]});
  const first = view();
  expect(await screen.findByText(/予約前のお知らせは予定されていません。/)).toBeTruthy();
  first.unmount();
  mocks.reminders.mockRejectedValue(new Error('offline'));
  view();
  expect(await screen.findByText(/お知らせの予定を取得できませんでした。予約の履歴をご確認ください。/)).toBeTruthy();
});
it('承認待ちでは確定した通知の約束をしない', () => {
  view('requested');
  expect(mocks.reminders).not.toHaveBeenCalled();
  expect(screen.queryByText(/1 時間前/)).toBeNull();
});
