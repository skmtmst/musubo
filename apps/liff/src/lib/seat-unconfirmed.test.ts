// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RestaurantCustomerBooking } from '@line-crm/shared';
import { setLiffContext } from './liff-auth.js';
import {
  SEAT_UNCONFIRMED_TTL_MS,
  classifyHold,
  forgetUnconfirmedHold,
  rememberUnconfirmedHold,
  storedUnconfirmedHold,
} from './seat-unconfirmed.js';

const NOW = Date.parse('2026-10-07T00:00:00Z');
const KEY = 'musubo-seat-unconfirmed-v1';

function row(overrides: Partial<RestaurantCustomerBooking> = {}): RestaurantCustomerBooking {
  return {
    id: 'h-1', storeId: 'st', startsAt: '2026-10-08T10:00:00.000Z', endsAt: '2026-10-08T12:00:00.000Z',
    guestCount: 2, status: 'pending', version: 1, holdExpiresAt: new Date(NOW + 60_000).toISOString(),
    note: null, customerPhone: null, seatType: 'table', ...overrides,
  };
}

describe('classifyHold：その仮押さえの予約だけで状態を決める', () => {
  it.each([
    ['受付済み', [row({ status: 'confirmed', holdExpiresAt: null })], 'confirmed'],
    ['期限内の仮押さえ', [row()], 'held'],
    ['取り消し済み', [row({ status: 'cancelled' })], 'cancelled'],
    ['期限切れの仮押さえ', [row({ holdExpiresAt: new Date(NOW - 1).toISOString() })], 'expired'],
    ['期限ちょうどは切れている', [row({ holdExpiresAt: new Date(NOW).toISOString() })], 'expired'],
    ['期限の無い仮押さえ', [row({ holdExpiresAt: null })], 'unknown'],
    ['期限が読めない仮押さえ', [row({ holdExpiresAt: 'x' })], 'unknown'],
    ['知らない状態', [row({ status: 'no_show' as never })], 'unknown'],
    ['一覧に無い', [row({ id: 'other', status: 'confirmed' })], 'unknown'],
    ['一覧が読めない', null, 'unknown'],
  ] as const)('%s → %s', (_label, rows, kind) => {
    expect(classifyHold(rows as RestaurantCustomerBooking[] | null, 'h-1', NOW).kind).toBe(kind);
  });

  it('同じ日時・人数の別の予約が受付済みでも、推測で受付済みにしない', () => {
    const twin = row({ id: 'twin', status: 'confirmed' });
    expect(classifyHold([twin], 'h-1', NOW).kind).toBe('unknown');
  });
});

describe('端末の控え', () => {
  beforeEach(() => {
    window.localStorage.clear();
    setLiffContext({ liffId: 'liff', lineUserId: 'U-alice', idToken: 'fixture' });
  });
  afterEach(() => {
    vi.restoreAllMocks();
    window.localStorage.clear();
  });

  it('店・本人ごとに控え、ほかの店・ほかの人の控えは使わない。中身は予約の番号と期限だけ', async () => {
    await rememberUnconfirmedHold('st', 'h-1', NOW);
    expect(await storedUnconfirmedHold('st', NOW)).toBe('h-1');
    expect(await storedUnconfirmedHold('other-store', NOW)).toBeNull();
    setLiffContext({ liffId: 'liff', lineUserId: 'U-bob', idToken: 'fixture' });
    expect(await storedUnconfirmedHold('st', NOW)).toBeNull();
    const raw = window.localStorage.getItem(KEY)!;
    expect(raw).not.toContain('U-alice');
    const entries = Object.values(JSON.parse(raw) as Record<string, object>);
    expect(entries).toEqual([{ holdId: 'h-1', expiresAt: NOW + SEAT_UNCONFIRMED_TTL_MS }]);
  });

  it('確かめたら消す。ほかの人の控えは残し、違う番号では消さない', async () => {
    await rememberUnconfirmedHold('st', 'h-1', NOW);
    setLiffContext({ liffId: 'liff', lineUserId: 'U-bob', idToken: 'fixture' });
    await rememberUnconfirmedHold('st', 'h-bob', NOW);
    setLiffContext({ liffId: 'liff', lineUserId: 'U-alice', idToken: 'fixture' });
    await forgetUnconfirmedHold('st', 'h-other', NOW);
    expect(await storedUnconfirmedHold('st', NOW)).toBe('h-1');
    await forgetUnconfirmedHold('st', 'h-1', NOW);
    expect(await storedUnconfirmedHold('st', NOW)).toBeNull();
    setLiffContext({ liffId: 'liff', lineUserId: 'U-bob', idToken: 'fixture' });
    expect(await storedUnconfirmedHold('st', NOW)).toBe('h-bob');
  });

  it('期限を過ぎた控えは使わず、読んだ時に消す', async () => {
    await rememberUnconfirmedHold('st', 'h-1', NOW);
    expect(await storedUnconfirmedHold('st', NOW + SEAT_UNCONFIRMED_TTL_MS)).toBeNull();
    expect(window.localStorage.getItem(KEY)).toBeNull();
  });

  it('壊れた控えは無視する', async () => {
    window.localStorage.setItem(KEY, '{broken');
    expect(await storedUnconfirmedHold('st', NOW)).toBeNull();
    window.localStorage.setItem(KEY, JSON.stringify(['x']));
    expect(await storedUnconfirmedHold('st', NOW)).toBeNull();
  });

  it('端末に保存できない・読めない時も止まらない（控えないだけ）', async () => {
    const quota = { getItem: () => null, setItem: () => { throw new Error('QuotaExceededError'); }, removeItem: () => undefined };
    const spy = vi.spyOn(window, 'localStorage', 'get').mockReturnValue(quota as unknown as Storage);
    await expect(rememberUnconfirmedHold('st', 'h-1', NOW)).resolves.toBeUndefined();
    await expect(storedUnconfirmedHold('st', NOW)).resolves.toBeNull();
    spy.mockImplementation(() => { throw new Error('SecurityError'); });
    await expect(rememberUnconfirmedHold('st', 'h-1', NOW)).resolves.toBeUndefined();
    await expect(storedUnconfirmedHold('st', NOW)).resolves.toBeNull();
    await expect(forgetUnconfirmedHold('st', 'h-1', NOW)).resolves.toBeUndefined();
  });

  it('本人が分からない時は控えない', async () => {
    setLiffContext({ liffId: 'liff', lineUserId: '', idToken: 'fixture' });
    await rememberUnconfirmedHold('st', 'h-1', NOW);
    expect(window.localStorage.getItem(KEY)).toBeNull();
    expect(await storedUnconfirmedHold('st', NOW)).toBeNull();
  });
});
