// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import SeatPick from './seat-pick.js';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });
const props = { timeZone: 'Asia/Tokyo', today: '2027-01-02', strip: [], band: [], reveal: 0, days: {}, date: '2027-01-02', startsAt: null, error: null, onGuest: vi.fn(), onDate: vi.fn(), onTime: vi.fn(), onRetry: vi.fn(), onVisibleStart: vi.fn(), onNeedDays: vi.fn() };
it.each([false, true])('人数を初めて選ぶと日時が出て、動きを減らす設定=%sを守る', reduced => {
  const scroll = vi.fn();
  HTMLElement.prototype.scrollIntoView = scroll;
  vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: reduced })));
  const { rerender } = render(<SeatPick {...props} guestCount={0} />);
  expect(screen.getByText('未選択')).toBeTruthy();
  expect(screen.queryByText('日にち・時間')).toBeNull();
  rerender(<SeatPick {...props} guestCount={1} />);
  expect(screen.getByText('日にち・時間')).toBeTruthy();
  expect(scroll).toHaveBeenCalledTimes(reduced ? 0 : 1);
  rerender(<SeatPick {...props} guestCount={2} />);
  expect(scroll).toHaveBeenCalledTimes(reduced ? 0 : 1);
});
