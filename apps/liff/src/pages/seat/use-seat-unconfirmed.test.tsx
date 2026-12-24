// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { RestaurantCustomerBooking } from '@line-crm/shared';

vi.mock('../../lib/api.js', () => ({ restaurantBookingApi: { mine: vi.fn() } }));
vi.mock('../../lib/user-message.js', async (importOriginal) => ({ ...(await importOriginal<typeof import('../../lib/user-message.js')>()), logFailure: vi.fn() }));

const { restaurantBookingApi } = await import('../../lib/api.js');
const { setLiffContext } = await import('../../lib/liff-auth.js');
const { rememberUnconfirmedHold, storedUnconfirmedHold } = await import('../../lib/seat-unconfirmed.js');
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

describe('別の店の画面へ替わった時', () => {
  it('前の店の照合の結果でこの店の画面を動かさず、前の店の予約をこの店の門に持ち込まない', async () => {
    await rememberUnconfirmedHold('a', 'h-a');
    let reply!: (value: { success: true; data: RestaurantCustomerBooking[] }) => void;
    vi.mocked(restaurantBookingApi.mine).mockReturnValueOnce(new Promise((resolve) => { reply = resolve; }));
    const first = deps('a');
    const { result, rerender } = renderHook((props: ReturnType<typeof deps>) => useSeatUnconfirmed(props), { initialProps: first });
    await waitFor(() => expect(restaurantBookingApi.mine).toHaveBeenCalledWith('a', 'h-a'));
    expect(result.current.unconfirmedId).toBe('h-a');
    const second = deps('b');
    rerender(second);
    await waitFor(() => expect(result.current.unconfirmedId).toBeNull());
    await act(async () => { reply({ success: true, data: [confirmed] }); });
    expect(first.showDone).not.toHaveBeenCalled();
    expect(second.showDone).not.toHaveBeenCalled();
    expect(result.current.unconfirmedId).toBeNull();
    await expect(Promise.resolve(result.current.holdGate('done'))).resolves.toBe(true);
    expect(restaurantBookingApi.mine).toHaveBeenCalledTimes(1);
    // 前の店の控えは端末に残り、その店で開いた時に照合する。
    expect(await storedUnconfirmedHold('a')).toBe('h-a');
  });

  it('控えを読んでいる途中に替わっても、前の店の控えを読み直さず、この店の門は開く', async () => {
    await rememberUnconfirmedHold('a', 'h-a');
    const { result, rerender } = renderHook((props: ReturnType<typeof deps>) => useSeatUnconfirmed(props), { initialProps: deps('a') });
    // 控えの読み取り（非同期）が終わる前に、別の店の画面へ替わる。
    rerender(deps('b'));
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    expect(restaurantBookingApi.mine).not.toHaveBeenCalled();
    expect(result.current.unconfirmedId).toBeNull();
    await expect(Promise.resolve(result.current.holdGate('done'))).resolves.toBe(true);
    expect(await storedUnconfirmedHold('a')).toBe('h-a');
  });

  it('控えを読んでいる途中に押した門は、待つ間に店が替わったらその押下では開かない', async () => {
    await rememberUnconfirmedHold('a', 'h-a');
    const { result, rerender } = renderHook((props: ReturnType<typeof deps>) => useSeatUnconfirmed(props), { initialProps: deps('a') });
    let gate!: Promise<boolean> | true;
    act(() => { gate = result.current.holdGate('done'); });
    expect(gate).not.toBe(true);
    rerender(deps('b'));
    await expect(Promise.resolve(gate)).resolves.toBe(false);
    expect(restaurantBookingApi.mine).not.toHaveBeenCalled();
    // この店の門は、改めて押せば開く。
    await expect(Promise.resolve(result.current.holdGate('done'))).resolves.toBe(true);
  });

  it('門の照合の途中に替わったら、前の店の受付済みの返事で受け付けましたを出さず、この店の門は開く', async () => {
    await rememberUnconfirmedHold('a', 'h-a');
    vi.mocked(restaurantBookingApi.mine).mockRejectedValueOnce(new Error('offline'));
    let reply!: (value: { success: true; data: RestaurantCustomerBooking[] }) => void;
    vi.mocked(restaurantBookingApi.mine).mockReturnValueOnce(new Promise((resolve) => { reply = resolve; }));
    const first = deps('a');
    const { result, rerender } = renderHook((props: ReturnType<typeof deps>) => useSeatUnconfirmed(props), { initialProps: first });
    // 開いた時の照合は読めず、控えたまま。
    await waitFor(() => expect(result.current.unconfirmedId).toBe('h-a'));
    let gate!: Promise<boolean> | true;
    act(() => { gate = result.current.holdGate('done'); });
    await waitFor(() => expect(restaurantBookingApi.mine).toHaveBeenCalledTimes(2));
    const second = deps('b');
    rerender(second);
    await act(async () => { reply({ success: true, data: [confirmed] }); });
    await expect(Promise.resolve(gate)).resolves.toBe(false);
    expect(first.showDone).not.toHaveBeenCalled();
    expect(second.showDone).not.toHaveBeenCalled();
    expect(result.current.unconfirmedId).toBeNull();
    await expect(Promise.resolve(result.current.holdGate('done'))).resolves.toBe(true);
    expect(await storedUnconfirmedHold('a')).toBe('h-a');
  });
});
