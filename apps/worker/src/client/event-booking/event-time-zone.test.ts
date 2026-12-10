// @vitest-environment happy-dom
import { act } from 'react';
import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from 'vitest';

/*
 * イベントの日時は、お客さまの端末の時間帯ではなく日本時間（イベントの時間帯の初期値）で出す。
 * 端末をタイ（UTC+7）にして、日本の 12月12日（土）00:30 の回が前日 22:30 に化けないことを確かめる。
 * process.env.TZ の書き換えが効かない実行方式では、最初の前提の試験が落ちて見逃しにならない。
 */
const DEVICE_TIME_ZONE = 'Asia/Bangkok';
const originalTimeZone = process.env.TZ;
beforeAll(() => { process.env.TZ = DEVICE_TIME_ZONE; });
afterAll(() => {
  if (originalTimeZone === undefined) delete process.env.TZ;
  else process.env.TZ = originalTimeZone;
});
afterEach(() => { vi.unstubAllGlobals(); vi.resetModules(); document.body.innerHTML = ''; });

// 日本時間 2026-12-12（土）00:30〜01:30 の回。世界時では前日 15:30〜16:30、タイでは前日 22:30〜23:30。
const STARTS_AT = '2026-12-11T15:30:00.000Z';
const ENDS_AT = '2026-12-11T16:30:00.000Z';
const JST_DAY = '2026/12/12(土)';
const JST_START = `${JST_DAY} 00:30`;

const ctx = { liffId: 'store', lineUserId: 'friend', idToken: 'fixture' };
const event = {
  id: 'event', name: '夜の相談会', venue_name: '本店', venue_url: null, image_url: null,
  description: null, description_centered: 0, max_bookings_per_friend: null as number | null,
  requires_approval: 0, cancel_deadline_hours_before: null, waitlist_enabled: 0,
  my_existing_booking: null as null | { id: string; status: string; slot_starts_at: string; line_account_id: string },
};
const slot = (startsAt = STARTS_AT, endsAt = ENDS_AT) => ({
  id: 'slot', event_id: 'event', starts_at: startsAt, ends_at: endsAt,
  capacity: 10, is_active: 1, active_count: 0, remaining: 10,
});
const myBooking = {
  id: 'booking', event_id: 'event', status: 'confirmed', customer_note: null, event_name: '夜の相談会',
  event_image_url: null, venue_name: '本店', venue_url: null, cancel_deadline_hours_before: null,
  slot_starts_at: STARTS_AT, slot_ends_at: ENDS_AT, event_description: null, confirmation_message_extra: null,
};

type Initial =
  | { kind: 'detail'; eventId: string }
  | { kind: 'history' }
  | { kind: 'booking-detail'; bookingId: string; fromTab: 'upcoming' | 'past' };

async function mount(
  initial: Initial,
  input: { event?: Partial<typeof event>; slots?: unknown[]; me?: unknown[]; post?: () => Response } = {},
) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  document.body.innerHTML = '<div id="app"></div>';
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const path = new URL(url).pathname;
    if (init?.method === 'POST') return input.post?.() ?? Response.json({ id: 'booking', status: 'confirmed' });
    if (path.endsWith('/slots')) return Response.json({ items: input.slots ?? [slot()] });
    if (path.endsWith('/events/me')) return Response.json({ items: input.me ?? [] });
    if (path.endsWith('/events/me/booking')) return Response.json(myBooking);
    return Response.json({ ...event, ...input.event });
  }));
  const { mountEventBooking } = await import('./main.js');
  await act(async () => mountEventBooking(document.getElementById('app')!, ctx, initial));
}

const text = () => document.body.textContent ?? '';
function slotButton(): HTMLButtonElement {
  const found = document.querySelector<HTMLButtonElement>('.eb-slot-btn');
  expect(found, '日時の枠のボタン').toBeTruthy();
  return found!;
}
function button(label: string): HTMLButtonElement {
  const found = [...document.querySelectorAll('button')].find(item => item.textContent?.includes(label));
  expect(found, label).toBeTruthy();
  return found!;
}

test('前提：端末はタイ（UTC+7）で動き、端末の時計で読むと日本の 00:30 が前日 22:30 になる', () => {
  expect(Intl.DateTimeFormat().resolvedOptions().timeZone).toBe(DEVICE_TIME_ZONE);
  expect(new Date(STARTS_AT).getTimezoneOffset()).toBe(-420);
  expect(new Date(STARTS_AT).toLocaleString('ja-JP', { hour: '2-digit', minute: '2-digit' })).toBe('22:30');
});

describe('時差のある端末で開いたイベントの画面', () => {
  test('申込画面の枠は、日本時間の日付と開始〜終了で出す', async () => {
    await mount({ kind: 'detail', eventId: 'event' });
    expect(slotButton().textContent).toContain(JST_DAY);
    expect(slotButton().textContent).toContain('00:30 〜 01:30');
    expect(text()).not.toContain('22:30');
    expect(text()).not.toContain('2026/12/11');
  });

  test('予約は1件までのイベントで予約済みの人には、予約した回を日本時間で出す', async () => {
    await mount({ kind: 'detail', eventId: 'event' }, {
      event: {
        max_bookings_per_friend: 1,
        my_existing_booking: { id: 'booking', status: 'confirmed', slot_starts_at: STARTS_AT, line_account_id: 'store' },
      },
    });
    expect(text()).toContain('予約済みです');
    expect(text()).toContain(JST_START);
    expect(text()).not.toContain('22:30');
  });

  test('複数予約できるイベントの「予約済みです」の行も日本時間で出す', async () => {
    await mount({ kind: 'detail', eventId: 'event' }, {
      event: {
        max_bookings_per_friend: 3,
        my_existing_booking: { id: 'booking', status: 'confirmed', slot_starts_at: STARTS_AT, line_account_id: 'store' },
      },
    });
    expect(text()).toContain(`✓ ${JST_START} の予約済みです`);
  });

  test('確認画面の日時と、重複したときの案内の日時を日本時間で出す', async () => {
    await mount({ kind: 'detail', eventId: 'event' }, {
      post: () => Response.json({
        error: 'duplicate_friend_booking',
        existing: { id: 'booking', status: 'confirmed', slot_starts_at: STARTS_AT },
      }, { status: 409 }),
    });
    await act(async () => slotButton().click());
    expect(text()).toContain('予約内容のご確認');
    const row = [...document.querySelectorAll('dl > div')].find(item => item.querySelector('dt')?.textContent === '日時');
    expect(row?.querySelector('dd')?.textContent).toBe(JST_START);
    await act(async () => button('予約をリクエスト').click());
    expect(text()).toContain(`このイベントは既に予約済みです（${JST_START}）。`);
    expect(text()).not.toContain('22:30');
  });

  test('予約履歴のカードは日本時間で出す', async () => {
    await mount({ kind: 'history' }, { me: [myBooking] });
    expect(text()).toContain('夜の相談会');
    expect(text()).toContain(JST_START);
    expect(text()).not.toContain('22:30');
  });

  test('予約詳細の日時は日本時間で出す', async () => {
    await mount({ kind: 'booking-detail', bookingId: 'booking', fromTab: 'upcoming' });
    expect(text()).toContain(`📅 ${JST_START}`);
    expect(text()).not.toContain('22:30');
  });

  test.each([
    ['オフセットの無い世界時（SQLite の書き方）', '2026-12-11 15:30:00', '2026-12-11 16:30:00'],
    ['日本時間のオフセット付き', '2026-12-12T00:30:00+09:00', '2026-12-12T01:30:00+09:00'],
  ])('%sで返った枠も、日本時間の 00:30〜01:30 で出す', async (_label, startsAt, endsAt) => {
    await mount({ kind: 'detail', eventId: 'event' }, { slots: [slot(startsAt, endsAt)] });
    expect(slotButton().textContent).toContain(JST_DAY);
    expect(slotButton().textContent).toContain('00:30 〜 01:30');
  });
});
