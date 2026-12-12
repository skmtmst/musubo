// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import SeatPick, { type DaySlots } from './seat-pick.js';
afterEach(cleanup);
it.each([['loading', ''], ['error', ''], [undefined, ''], [[], '満席']] as const)('未取得の古い理由を札に使わず、枠なし満席は理由を優先する: %s', (value, mark) => {
  render(<SeatPick timeZone="Asia/Tokyo" today="2026-12-11" strip={['2026-12-11']} days={{ '2026-12-11': value as DaySlots }} reasons={{ '2026-12-11': value instanceof Array ? 'full' : 'regular_closed' }} guestCount={2} date="2026-12-11" startsAt={null} error={null} onGuest={vi.fn()} onDate={vi.fn()} onTime={vi.fn()} onRetry={vi.fn()} />);
  const button = screen.getByRole('radio');
  expect(button.textContent).toBe(`金11${mark}`);
});
