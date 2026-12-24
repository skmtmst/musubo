// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { RestaurantCustomerBooking } from '@line-crm/shared';

vi.mock('../../lib/api.js', () => ({ restaurantBookingApi: { mine: vi.fn() } }));
vi.mock('../../lib/user-message.js', async (importOriginal) => ({ ...(await importOriginal<typeof import('../../lib/user-message.js')>()), logFailure: vi.fn() }));

const { restaurantBookingApi } = await import('../../lib/api.js');
const { setLiffContext } = await import('../../lib/liff-auth.js');
const { SEAT_UNCONFIRMED_TTL_MS, rememberUnconfirmedHold, storedUnconfirmedEntry } = await import('../../lib/seat-unconfirmed.js');
/** この店・この本人の控えの hold.id（無ければ null）。 */
const storedUnconfirmedHold = async (storeId: string, now?: number) => (await storedUnconfirmedEntry(storeId, now))?.holdId ?? null;
const { useSeatUnconfirmed } = await import('./use-seat-unconfirmed.js');

const NOW = Date.parse('2026-10-07T00:00:00Z');
const confirmed: RestaurantCustomerBooking = {
  id: 'h-a', storeId: 'a', startsAt: '2026-10-07T10:00:00.000Z', endsAt: '2026-10-07T12:00:00.000Z', guestCount: 2,
  status: 'confirmed', version: 2, holdExpiresAt: null, note: null, customerPhone: null, seatType: 'table',
};

function deps(storeId: string) {
  return {
    store: { id: storeId }, ready: true, showMine: false,
    busyRef: { current: false }, requestId: { current: null as string | null },
    setBusy: vi.fn(), setSubmittingKind: vi.fn(), setError: vi.fn(), setHold: vi.fn(), setExpired: vi.fn(),
    setDoneNotice: vi.fn(), setResult: vi.fn(), showDone: vi.fn(), queueRelease: vi.fn(async () => {}),
  };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(NOW));
  window.localStorage.clear();
  setLiffContext({ liffId: 'liff', lineUserId: 'U-1', idToken: 'fixture' });
});
afterEach(() => {
  vi.useRealTimers();
  window.localStorage.clear();
});

const flush = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
/** 約束が終わったか（古い押下の続きは終わらない約束で止める）。 */
function watch(gate: Promise<boolean> | true) {
  const done = vi.fn();
  void Promise.resolve(gate).then(done);
  return done;
}

describe('画面を閉じた後に届いた返事（店を替えた時も同じ）', () => {
  it('開いた時の照合：受付済みの返事でも受け付けましたを出さず、控えは端末に残す（その店を開いた時に照合する）', async () => {
    await rememberUnconfirmedHold('a', 'h-a');
    let reply!: (value: { success: true; data: RestaurantCustomerBooking[] }) => void;
    vi.mocked(restaurantBookingApi.mine).mockReturnValueOnce(new Promise((resolve) => { reply = resolve; }));
    const d = deps('a');
    const { result, unmount } = renderHook(() => useSeatUnconfirmed(d));
    await waitFor(() => expect(restaurantBookingApi.mine).toHaveBeenCalledWith('a', 'h-a'));
    expect(result.current.unconfirmedId).toBe('h-a');
    unmount();
    await act(async () => { reply({ success: true, data: [confirmed] }); });
    expect(d.showDone).not.toHaveBeenCalled();
    expect(d.setResult).not.toHaveBeenCalled();
    expect(await storedUnconfirmedHold('a')).toBe('h-a');
  });

  it('控えの読み取り：読み終わっても照合しない', async () => {
    await rememberUnconfirmedHold('a', 'h-a');
    const { unmount } = renderHook(() => useSeatUnconfirmed(deps('a')));
    unmount();
    await flush();
    expect(restaurantBookingApi.mine).not.toHaveBeenCalled();
    expect(await storedUnconfirmedHold('a')).toBe('h-a');
  });

  it('控えを読んでいる途中に押した門：その押下の続きは行わない', async () => {
    const d = deps('a');
    const { result, unmount } = renderHook(() => useSeatUnconfirmed(d));
    let gate!: Promise<boolean> | true;
    act(() => { gate = result.current.holdGate('done'); });
    expect(gate).not.toBe(true);
    const done = watch(gate);
    unmount();
    await flush();
    expect(done).not.toHaveBeenCalled();
  });

  it('門の照合：まだ仮押さえで返している途中に閉じたら、返した後に読み直さず、門の続きも受け付けましたも出さない', async () => {
    await rememberUnconfirmedHold('a', 'h-a');
    const held = { ...confirmed, status: 'pending' as const, holdExpiresAt: new Date(NOW + 600000).toISOString(), holdState: 'held' as const };
    vi.mocked(restaurantBookingApi.mine).mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ success: true, data: [held] });
    let released!: () => void;
    const d = { ...deps('a'), queueRelease: vi.fn(() => new Promise<void>((resolve) => { released = resolve; })) };
    const { result, unmount } = renderHook(() => useSeatUnconfirmed(d));
    await waitFor(() => expect(result.current.unconfirmedId).toBe('h-a'));
    let gate!: Promise<boolean> | true;
    act(() => { gate = result.current.holdGate('done'); });
    const done = watch(gate);
    await waitFor(() => expect(d.queueRelease).toHaveBeenCalledWith('h-a', 2));
    unmount();
    await act(async () => { released(); });
    await flush();
    expect(restaurantBookingApi.mine).toHaveBeenCalledTimes(2);
    expect(done).not.toHaveBeenCalled();
    expect(d.showDone).not.toHaveBeenCalled();
    expect(await storedUnconfirmedHold('a')).toBe('h-a');
  });
});

describe('控えの24時間（最初に控えた時から。延ばさない）', () => {
  async function openUnknown(d: ReturnType<typeof deps>) {
    await rememberUnconfirmedHold('a', 'h-a');
    vi.mocked(restaurantBookingApi.mine).mockRejectedValue(new Error('offline'));
    const hook = renderHook(() => useSeatUnconfirmed(d));
    await waitFor(() => expect(hook.result.current.unconfirmedId).toBe('h-a'));
    await flush();
    return hook;
  }

  it('開いたまま24時間ちょうどになったら、門は照合せずに開き、控えは端末に戻らない', async () => {
    const d = deps('a');
    const { result } = await openUnknown(d);
    vi.setSystemTime(new Date(NOW + SEAT_UNCONFIRMED_TTL_MS));
    let gate!: Promise<boolean> | true;
    act(() => { gate = result.current.holdGate('done'); });
    expect(gate).toBe(true);
    expect(restaurantBookingApi.mine).toHaveBeenCalledTimes(1);
    await flush();
    expect(window.localStorage.getItem('musubo-seat-unconfirmed-v1')).toBeNull();
  });

  it('24時間の1ミリ秒手前では閉じたまま。照合しても控えの期限は延びない', async () => {
    const d = deps('a');
    const { result } = await openUnknown(d);
    vi.setSystemTime(new Date(NOW + SEAT_UNCONFIRMED_TTL_MS - 1));
    await expect(Promise.resolve(result.current.holdGate('done'))).resolves.toBe(false);
    expect(restaurantBookingApi.mine).toHaveBeenCalledTimes(2);
    expect(await storedUnconfirmedEntry('a')).toEqual({ holdId: 'h-a', expiresAt: NOW + SEAT_UNCONFIRMED_TTL_MS });
  });
});
