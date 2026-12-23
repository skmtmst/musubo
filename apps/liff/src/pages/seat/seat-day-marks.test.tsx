// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import SeatPick, { type DaySlots } from './seat-pick.js';
afterEach(cleanup);
it.each([['loading', ''], ['error', ''], [undefined, ''], [[], '満席']] as const)('未取得の古い理由を札に使わず、枠なし満席は理由を優先する: %s', (value, mark) => {
  render(<SeatPick timeZone="Asia/Tokyo" today="2026-12-11" strip={['2026-12-11']} band={['2026-12-11']} reveal={0} onVisibleStart={() => {}} onNeedDays={() => {}} days={{ '2026-12-11': value as DaySlots }} reasons={{ '2026-12-11': value instanceof Array ? 'full' : 'regular_closed' }} guestCount={2} date="2026-12-11" startsAt={null} error={null} onGuest={vi.fn()} onDate={vi.fn()} onTime={vi.fn()} onRetry={vi.fn()} />);
  const button = screen.getByRole('radio');
  expect(button.textContent).toBe(`金11${mark}`);
});

it('臨時休業と貸切が混ざる日も満席と誤案内しない', () => {
  const date = '2026-12-11';
  render(<SeatPick timeZone="Asia/Tokyo" today={date} strip={[date]} band={[date]} reveal={0} onVisibleStart={() => {}} onNeedDays={() => {}} days={{ [date]: [
    { startsAt: date + 'T08:00:00Z', endsAt: date + 'T09:00:00Z', available: false, remainingTables: 0, seatTypes: [], unavailableReason: 'temporary_closed' },
    { startsAt: date + 'T09:00:00Z', endsAt: date + 'T10:00:00Z', available: false, remainingTables: 0, seatTypes: [], unavailableReason: 'private_event' },
  ] }} reasons={{}} guestCount={2} date={date} startsAt={null} error={null} onGuest={vi.fn()} onDate={vi.fn()} onTime={vi.fn()} onRetry={vi.fn()} />);
  const button = screen.getByRole('radio', { name: /12月11日.*受付なし/ });
  expect(button.textContent).toBe('金11休み');
  expect(button).toHaveProperty('disabled', true);
  expect(screen.queryByText(/は満席です/)).toBeNull();
});
