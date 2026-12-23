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
  fireEvent.change(screen.getByLabelText('日にちを選ぶ'), { target: { value: '2026-12-10' } });
  fireEvent.change(screen.getByLabelText('日にちを選ぶ'), { target: { value: '2026-12-14' } });
  expect(pick).not.toHaveBeenCalled();
});
it('日付の枠に重なる入力が直接押されて端末カレンダーを開き、端の日は矢印を押せない', () => {
  const { rerender } = render(<BookingDateNavigation date="2026-12-11" today="2026-12-11" max="2026-12-13" onDate={vi.fn()} />);
  const input = screen.getByLabelText('日にちを選ぶ') as HTMLInputElement;
  const picker = vi.fn(); Object.defineProperty(input, 'showPicker', { value: picker, configurable: true });
  expect(input.type).toBe('date'); expect(input.tabIndex).toBe(0);
  fireEvent.click(input); expect(picker).toHaveBeenCalledOnce();
  expect(screen.getByRole('button', { name: '前の日' })).toHaveProperty('disabled', true);
  expect(input.min).toBe('2026-12-11'); expect(input.max).toBe('2026-12-13');
  rerender(<BookingDateNavigation date="2026-12-13" today="2026-12-11" max="2026-12-13" onDate={vi.fn()} />);
  expect(screen.getByRole('button', { name: '次の日' })).toHaveProperty('disabled', true);
});
it('カレンダーを開く命令が使えない端末でも、押したときに失敗しない。選んだ日へ飛ぶ', () => {
  const pick = vi.fn();
  render(<BookingDateNavigation date="2026-12-24" today="2026-12-23" onDate={pick} />);
  const input = screen.getByLabelText('日にちを選ぶ') as HTMLInputElement;
  Object.defineProperty(input, 'showPicker', { value: undefined, configurable: true });
  fireEvent.click(input);
  fireEvent.change(input, { target: { value: '2027-02-14' } });
  expect(pick).toHaveBeenCalledWith('2027-02-14');
});
