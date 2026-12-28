// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RestaurantCustomerBooking } from '@line-crm/shared';
import { setLiffContext } from './liff-auth.js';
import {
  SEAT_UNCONFIRMED_TTL_MS,
  classifyHold,
  forgetUnconfirmedHold,
  rememberUnconfirmedHold,
  storedUnconfirmedEntry,
} from './seat-unconfirmed.js';

const storedUnconfirmedHold = async (storeId: string, now?: number) => (await storedUnconfirmedEntry(storeId, now))?.holdId ?? null;

const NOW = Date.parse('2026-10-07T00:00:00Z');
const KEY = 'musubo-seat-unconfirmed-v1';
const LATER = NOW + SEAT_UNCONFIRMED_TTL_MS;

function row(overrides: Partial<RestaurantCustomerBooking> = {}): RestaurantCustomerBooking {
  return {
    id: 'h-1', storeId: 'st', startsAt: '2026-10-08T10:00:00.000Z', endsAt: '2026-10-08T12:00:00.000Z',
    guestCount: 2, status: 'pending', version: 1, holdExpiresAt: new Date(NOW + 60_000).toISOString(),
    note: null, customerPhone: null, seatType: 'table', ...overrides,
  };
}

describe('classifyHold：お店がその仮押さえについて返した状態だけで決める（端末の時計は見ない）', () => {
  const past = new Date(NOW - 3_600_000).toISOString();
  it.each([
    ['受付済み', [row({ status: 'confirmed', holdExpiresAt: null })], 'confirmed'],
    ['取り消し済み', [row({ status: 'cancelled' })], 'cancelled'],
    ['お店が期限切れと返した', [row({ holdState: 'expired' })], 'expired'],
    ['お店がまだ押さえていると返した（端末では期限を過ぎていても）', [row({ holdState: 'held', holdExpiresAt: past })], 'held'],
    ['端末では期限を過ぎていても、お店が何も言わなければ読めない', [row({ holdExpiresAt: past })], 'unknown'],
    ['holdState の無い仮押さえ（古いお店側）', [row()], 'unknown'],
    ['知らない holdState', [row({ holdState: 'gone' as never })], 'unknown'],
    ['期限切れの印が付いていても仮押さえでない', [row({ status: 'no_show' as never, holdState: 'expired' })], 'unknown'],
    ['知らない状態', [row({ status: 'no_show' as never })], 'unknown'],
    ['別の店の行', [row({ storeId: 'other', status: 'cancelled' })], 'unknown'],
    ['版が読めない行', [row({ status: 'cancelled', version: 'x' as never })], 'unknown'],
    ['行が無い', [row({ id: 'other', status: 'confirmed' })], 'unknown'],
    ['空の返事', [], 'unknown'],
    ['形の違う返事', { id: 'h-1' }, 'unknown'],
    ['読めない', null, 'unknown'],
  ] as const)('%s → %s', (_label, rows, kind) => {
    expect(classifyHold(rows as unknown as RestaurantCustomerBooking[] | null, 'st', 'h-1').kind).toBe(kind);
  });

  it('同じ日時・人数の別の予約が受付済みでも、推測で受付済みにしない', () => {
    const twin = row({ id: 'twin', status: 'confirmed' });
    expect(classifyHold([twin], 'st', 'h-1').kind).toBe('unknown');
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
    await rememberUnconfirmedHold('st', 'h-1', LATER, NOW);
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
    await rememberUnconfirmedHold('st', 'h-1', LATER, NOW);
    setLiffContext({ liffId: 'liff', lineUserId: 'U-bob', idToken: 'fixture' });
    await rememberUnconfirmedHold('st', 'h-bob', LATER, NOW);
    setLiffContext({ liffId: 'liff', lineUserId: 'U-alice', idToken: 'fixture' });
    await forgetUnconfirmedHold('st', 'h-other', NOW);
    expect(await storedUnconfirmedHold('st', NOW)).toBe('h-1');
    await forgetUnconfirmedHold('st', 'h-1', NOW);
    expect(await storedUnconfirmedHold('st', NOW)).toBeNull();
    setLiffContext({ liffId: 'liff', lineUserId: 'U-bob', idToken: 'fixture' });
    expect(await storedUnconfirmedHold('st', NOW)).toBe('h-bob');
  });

  it('期限を過ぎた控えは使わず、読んだ時に消す', async () => {
    await rememberUnconfirmedHold('st', 'h-1', LATER, NOW);
    expect(await storedUnconfirmedHold('st', NOW + SEAT_UNCONFIRMED_TTL_MS)).toBeNull();
    expect(window.localStorage.getItem(KEY)).toBeNull();
  });

  it('渡した期限で書き、期限を過ぎた控えは書かない（消えた控えを遅い書き込みで作り直さない）', async () => {
    await rememberUnconfirmedHold('st', 'h-1', LATER, NOW);
    expect(await storedUnconfirmedEntry('st', NOW)).toEqual({ holdId: 'h-1', expiresAt: LATER });
    expect(await storedUnconfirmedHold('st', LATER)).toBeNull();
    await rememberUnconfirmedHold('st', 'h-1', LATER, LATER);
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
    await expect(rememberUnconfirmedHold('st', 'h-1', LATER, NOW)).resolves.toBeUndefined();
    await expect(storedUnconfirmedHold('st', NOW)).resolves.toBeNull();
    spy.mockImplementation(() => { throw new Error('SecurityError'); });
    await expect(rememberUnconfirmedHold('st', 'h-1', LATER, NOW)).resolves.toBeUndefined();
    await expect(storedUnconfirmedHold('st', NOW)).resolves.toBeNull();
    await expect(forgetUnconfirmedHold('st', 'h-1', NOW)).resolves.toBeUndefined();
  });

  it('本人が分からない時は控えない', async () => {
    setLiffContext({ liffId: 'liff', lineUserId: '', idToken: 'fixture' });
    await rememberUnconfirmedHold('st', 'h-1', LATER, NOW);
    expect(window.localStorage.getItem(KEY)).toBeNull();
    expect(await storedUnconfirmedHold('st', NOW)).toBeNull();
  });
});
