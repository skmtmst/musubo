// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import BookingDateNavigation from './booking-date-navigation.js';
afterEach(cleanup);
it('前後は1日ずつ、受付期間の外の日付は渡さない', () => {
  const pick = vi.fn();
  render(<BookingDateNavigation date="2026-12-12" today="2026-12-11" max="2026-12-13" onDate={pick} />);
  fireEvent.click(screen.getByRole('button', { name: '前の日' }));
  expect(pick).toHaveBeenLastCalledWith('2026-12-11');
  fireEvent.click(screen.getByRole('button', { name: '次の日' }));
  expect(pick).toHaveBeenLastCalledWith('2026-12-13');
  pick.mockClear();
  fireEvent.change(screen.getByLabelText('ほかの日'), { target: { value: '2026-12-10' } });
  fireEvent.change(screen.getByLabelText('ほかの日'), { target: { value: '2026-12-14' } });
  expect(pick).not.toHaveBeenCalled();
});
it('日付ボタンは端末カレンダーを開き、端の日は矢印を押せない', () => {
  const { rerender } = render(<BookingDateNavigation date="2026-12-11" today="2026-12-11" max="2026-12-13" onDate={vi.fn()} />);
  const input = screen.getByLabelText('ほかの日') as HTMLInputElement;
  const picker = vi.fn(); Object.defineProperty(input, 'showPicker', { value: picker, configurable: true });
  fireEvent.click(screen.getByRole('button', { name: '日にちを選ぶ' })); expect(picker).toHaveBeenCalledOnce();
  expect(screen.getByRole('button', { name: '前の日' })).toHaveProperty('disabled', true);
  expect(input.min).toBe('2026-12-11'); expect(input.max).toBe('2026-12-13');
  rerender(<BookingDateNavigation date="2026-12-13" today="2026-12-11" max="2026-12-13" onDate={vi.fn()} />);
  expect(screen.getByRole('button', { name: '次の日' })).toHaveProperty('disabled', true);
});
