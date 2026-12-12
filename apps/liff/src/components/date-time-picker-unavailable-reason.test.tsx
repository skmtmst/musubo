// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import DateTimePicker from './date-time-picker.js';
import { api, type MenuItem, type StaffItem } from '../lib/api.js';
vi.mock('../lib/api.js', () => ({ api: { availability: vi.fn(), bookingSettings: vi.fn() } }));
vi.mock('../lib/user-message.js', async load => ({ ...await load<typeof import('../lib/user-message.js')>(), logFailure: vi.fn() }));
const menu: MenuItem = { id: 'menu', name: 'カット', category_label: null, description: null, duration_minutes: 60, buffer_after_minutes: 0, base_price: 5000, sort_order: 0 };
const staff: StaffItem = { id: 'staff', display_name: '指名なし', role: null, profile_image_url: null, bio: null, is_designation_optional: 1, price: 5000, duration_minutes: 60 };
const memory = new Map<string, string>();
Object.defineProperty(window, 'localStorage', { configurable: true, value: { getItem: (key: string) => memory.get(key) ?? null, setItem: (key: string, value: string) => memory.set(key, value), removeItem: (key: string) => memory.delete(key) } });
function settings(days = 7, dots = 1) { vi.mocked(api.bookingSettings).mockResolvedValue({ liff_date_view: 'calendar', liff_calendar_mode: 'month-only', liff_vacancy_dots: dots, booking_window_days: days }); }
function draw(selected: { date: string; start: string } | null = null) { const select = vi.fn(), confirm = vi.fn(), back = vi.fn(); render(<DateTimePicker menu={menu} staff={staff} selected={selected} onSelect={select} onConfirm={confirm} onBackToStaff={back} />); return { select, confirm, back }; }
beforeEach(() => { vi.resetAllMocks(); memory.clear(); vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2026-11-01T03:00:00Z')); settings(); vi.mocked(api.availability).mockResolvedValue({ by_staff: [], closed_dates: [] }); });
afterEach(() => { cleanup(); vi.useRealTimers(); });
describe('予約できない理由の札', () => {
  it.each(['list', 'calendar'] as const)('%s：締切・期間外と満席を既存の札で区別する', async view => {
    vi.mocked(api.bookingSettings).mockResolvedValue({ liff_date_view: view, liff_calendar_mode: view === 'list' ? 'week-only' : 'month-only', booking_window_days: 7 });
    vi.mocked(api.availability).mockResolvedValue({ by_staff: [{ staff_id: 'staff', display_name: '指名なし', slots: [
      { date: '2026-11-04', start: '10:00', end: '11:00' },
      { date: '2026-11-05', start: '10:00', end: '11:00', state: 'full', remaining: 0 },
    ], unavailable_dates: { '2026-11-01': 'past_cutoff', '2026-11-02': 'booking_window', '2026-11-03': 'regular_closed', '2026-11-05': 'full' } }], closed_dates: ['2026-11-03'] });
    const cb = draw();
    for (const date of [1, 2]) {
      const ended = await screen.findByRole('button', { name: `11月${date}日 受付終了` });
      expect(ended.textContent).toContain('締切'); expect(ended).toHaveProperty('disabled', true);
      fireEvent.click(ended);
    }
    const full = screen.getByRole('button', { name: '11月5日 満席' });
    expect(full.textContent).toContain('満席'); expect(full.textContent).not.toContain('受付終了');
    expect(screen.getByRole('button', { name: '11月3日 お休み' })).toHaveProperty('disabled', true);
    expect(screen.getByRole('button', { name: '11月4日 空きあり' })).toHaveProperty('disabled', false);
    expect(cb.select).not.toHaveBeenCalled(); expect(cb.confirm).not.toHaveBeenCalled();
  });
  it.each(['list', 'calendar'] as const)('%s：理由が満席でも待ち用の時刻がなければ日を押せない', async view => {
    vi.mocked(api.bookingSettings).mockResolvedValue({ liff_date_view: view, liff_calendar_mode: view === 'list' ? 'week-only' : 'month-only', booking_window_days: 7 });
    vi.mocked(api.availability).mockResolvedValue({ by_staff: [{ staff_id: 'staff', display_name: '指名なし', slots: [
      { date: '2026-11-04', start: '10:00', end: '11:00' },
    ], unavailable_dates: { '2026-11-05': 'full' } }] });
    draw(); const full = await screen.findByRole('button', { name: '11月5日 満席' });
    expect(full.textContent).toContain('満席'); expect(full).toHaveProperty('disabled', true);
    if (view === 'list') {
      expect(full.className).toContain('bg-liff-off-bg');
      expect(full.className).toContain('disabled:text-liff-off-ink');
    }
  });
  it('古い応答に理由がなくても空きと満席の選択を維持する', async () => {
    vi.mocked(api.availability).mockResolvedValue({ by_staff: [{ staff_id: 'staff', display_name: '指名なし', slots: [
      { date: '2026-11-04', start: '10:00', end: '11:00' },
      { date: '2026-11-05', start: '10:00', end: '11:00', state: 'full', remaining: 0 },
    ] }] });
    draw(); expect(await screen.findByRole('button', { name: '11月4日 空きあり' })).toHaveProperty('disabled', false);
    expect(screen.getByRole('button', { name: '11月5日 満席' })).toHaveProperty('disabled', false);
  });
  it('満席の理由だけで時刻がない週も、空週の案内から次の週・担当選び直しへ進める', async () => {
    vi.mocked(api.bookingSettings).mockResolvedValue({ liff_date_view: 'list', liff_calendar_mode: 'week-only', booking_window_days: 7 });
    vi.mocked(api.availability).mockResolvedValueOnce({ by_staff: [{ staff_id: 'staff', display_name: '指名なし', slots: [],
      unavailable_dates: { '2026-11-01': 'full', '2026-11-02': 'past_cutoff', '2026-11-03': 'regular_closed', '2026-11-04': 'exception_closed', '2026-11-05': 'booking_window' },
    }], closed_dates: ['2026-11-03', '2026-11-04'] }).mockResolvedValue({ by_staff: [], closed_dates: [] });
    const cb = draw(); await screen.findByText('この週は空きがありません');
    expect(screen.queryByRole('group', { name: '日付' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '次の週を見る' }));
    await screen.findByText('11月8日（日）');
    expect(api.availability).toHaveBeenLastCalledWith('menu', 'staff', '2026-11-08', '2026-11-08', []);
    fireEvent.click(screen.getByRole('button', { name: '担当を選び直す' })); expect(cb.back).toHaveBeenCalledOnce();
    expect(cb.select).not.toHaveBeenCalled(); expect(cb.confirm).not.toHaveBeenCalled();
  });
  it.each(['list', 'calendar'] as const)('%s：stateを省略した古い満席枠でも空き通知へ進める', async view => {
    vi.mocked(api.bookingSettings).mockResolvedValue({ liff_date_view: view, liff_calendar_mode: view === 'list' ? 'week-only' : 'month-only', booking_window_days: 7 });
    vi.mocked(api.availability).mockResolvedValue({ by_staff: [{ staff_id: 'staff', display_name: '指名なし', slots: [
      { date: '2026-11-05', start: '10:00', end: '11:00', remaining: 0 },
    ] }] });
    draw(); const full = await screen.findByRole('button', { name: '11月5日 満席' });
    expect(full).toHaveProperty('disabled', false); fireEvent.click(full);
    if (view === 'calendar') fireEvent.click(screen.getByRole('button', { name: 'この日の時間を選ぶ' }));
    expect(await screen.findByRole('button', { name: '10:00に空いたら知らせる' })).toHaveProperty('disabled', false);
  });
  it.each(['list', 'calendar'] as const)('%s：明示的に閉じた時刻は残り0でも満席の待ち枠にしない', async view => {
    vi.mocked(api.bookingSettings).mockResolvedValue({ liff_date_view: view, liff_calendar_mode: view === 'list' ? 'week-only' : 'month-only', booking_window_days: 7 });
    vi.mocked(api.availability).mockResolvedValue({ by_staff: [{ staff_id: 'staff', display_name: '指名なし', slots: [
      { date: '2026-11-04', start: '10:00', end: '11:00' },
      { date: '2026-11-05', start: '10:00', end: '11:00', state: 'closed', remaining: 0 },
    ] }] });
    draw(); expect(await screen.findByRole('button', { name: '11月5日 空きなし' })).toHaveProperty('disabled', true);
    expect(screen.queryByRole('button', { name: '11月5日 満席' })).toBeNull();
    expect(screen.queryByRole('button', { name: /空いたら知らせる/ })).toBeNull();
  });

  it('1日送りで締切の日を見ても満席や通知と誤案内しない', async () => {
    vi.mocked(api.bookingSettings).mockResolvedValue({ liff_date_view: 'list', liff_calendar_mode: 'week-only', booking_window_days: 7 });
    vi.mocked(api.availability).mockResolvedValue({ by_staff: [{ staff_id: 'staff', display_name: '指名なし', slots: [
      { date: '2026-11-02', start: '10:00', end: '11:00' },
    ], unavailable_dates: { '2026-11-01': 'past_cutoff' } }] });
    draw(); await screen.findByRole('button', { name: '11月2日 空きあり', pressed: true });
    fireEvent.click(screen.getByRole('button', { name: '前の日' }));
    expect(await screen.findByText('この日は受付終了です。ほかの日を選んでください。')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /空いたら知らせる/ })).toBeNull();
  });

  it('点を隠しても締切と満席は残し、締切日を月の選択へ持ち込まない', async () => {
    vi.mocked(api.bookingSettings).mockResolvedValue({ liff_date_view: 'list', liff_calendar_mode: 'week-first', liff_vacancy_dots: 0, booking_window_days: 7 });
    vi.mocked(api.availability).mockResolvedValue({ by_staff: [{ staff_id: 'staff', display_name: '指名なし', slots: [
      { date: '2026-11-02', start: '10:00', end: '11:00' },
      { date: '2026-11-03', start: '10:00', end: '11:00', state: 'full', remaining: 0 },
    ], unavailable_dates: { '2026-11-01': 'past_cutoff' } }] });
    draw(); const open = await screen.findByRole('button', { name: '11月2日 空きあり', pressed: true });
    expect(open.textContent).not.toContain('空き');
    expect(screen.getByRole('button', { name: '11月1日 受付終了' }).textContent).toContain('締切');
    expect(screen.getByRole('button', { name: '11月3日 満席' }).textContent).toContain('満席');
    fireEvent.click(screen.getByRole('button', { name: '前の日' }));
    fireEvent.click(screen.getByRole('radio', { name: 'カレンダー' }));
    expect((await screen.findByRole('button', { name: '11月1日 受付終了' })).getAttribute('aria-pressed')).toBe('false');
    expect(screen.getByRole('button', { name: 'この日の時間を選ぶ' })).toHaveProperty('disabled', true);
  });

});

describe('店舗の表示設定と日単位の理由表示', () => {
  it.each(['list', 'calendar'] as const)('%s：満席非表示でも締切と休業は残し、理由メタデータから満席を再表示しない', async view => {
    vi.mocked(api.bookingSettings).mockResolvedValue({ liff_date_view: view, liff_calendar_mode: view === 'list' ? 'week-only' : 'month-only', booking_window_days: 7, liff_show_full_slots: false, liff_waitlist_enabled: false });
    vi.mocked(api.availability).mockResolvedValue({ by_staff: [{ staff_id: 'staff', display_name: '指名なし', slots: [
      { date: '2026-11-04', start: '10:00', end: '11:00' },
      { date: '2026-11-05', start: '10:00', end: '11:00', state: 'full', remaining: 0 },
    ], unavailable_dates: { '2026-11-01': 'past_cutoff', '2026-11-03': 'regular_closed', '2026-11-05': 'full' } }], closed_dates: ['2026-11-03'] });
    draw();
    expect(await screen.findByRole('button', { name: '11月1日 受付終了' })).toHaveProperty('disabled', true);
    expect(screen.getByRole('button', { name: '11月3日 お休み' })).toHaveProperty('disabled', true);
    expect(screen.queryByRole('button', { name: /11月5日 満席/ })).toBeNull();
    expect(screen.getByRole('button', { name: '11月5日 空きなし' })).toHaveProperty('disabled', true);
    expect(screen.queryByRole('button', { name: /空いたら知らせる/ })).toBeNull();
  });
});
