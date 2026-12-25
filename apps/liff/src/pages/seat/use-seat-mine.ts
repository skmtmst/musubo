import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { CustomerSeatWaitlist, RestaurantCustomerBooking } from '@line-crm/shared';
import { api, restaurantBookingApi } from '../../lib/api.js';
import { seatErrorMessage, upcomingBookings } from '../../lib/seat-reserve.js';
import { logFailure } from '../../lib/user-message.js';
import type { Store, View } from './seat-reserve-types.js';
import type { SeatOperations } from './use-seat-operation.js';

type MineOperationKind = 'cancel' | 'unwaitlist';

type UseSeatMineDeps = {
  store: Store | null;
  loadState: 'loading' | 'error' | 'missing' | 'ready';
  view: View;
  setView: (next: View, options?: { replace?: boolean }) => void;
  popGeneration: number;
  requestContext: string;
  ops: Pick<SeatOperations<MineOperationKind>, 'begin' | 'isCurrent' | 'hold' | 'release' | 'busyRef'>;
  setError: (value: string | null) => void;
};

/**
 * 席の予約の「自分の予約・空いたら知らせる」の一覧、読み込み、取り消し、登録解除を扱う。
 *
 * - 一覧の段を開いた時（ボタン・端末の戻る／進む）は、開いた時の初期読み込みと重ならない限り毎回読み直す。
 * - 一覧を離れた・別の操作が始まった時は、進行中の一覧取得・予約取り消し・待ち解除の返事を画面に反映しない。
 * - ［新しく予約する］で確定済みの控えをそのまま通してよいかは、一覧を読み終えて失敗が無く、確定済みとして画面に出ているかで判定する。
 */
export function useSeatMine(deps: UseSeatMineDeps) {
  const { store, loadState, view, setView, popGeneration, requestContext, ops, setError } = deps;
  const opsRef = useRef(ops);
  opsRef.current = ops;
  const viewRef = useRef(view);
  viewRef.current = view;

  const [mine, setMine] = useState<RestaurantCustomerBooking[]>([]);
  const mineRef = useRef<RestaurantCustomerBooking[]>([]);
  const [mineLoading, setMineLoading] = useState(false);
  const mineLoadingRef = useRef(false);
  const [mineRefreshFailed, setMineRefreshFailed] = useState(false);
  const mineRefreshFailedRef = useRef(false);
  const [mineNotice, setMineNotice] = useState<string | null>(null);
  /** 一覧の段へ切り替わる途中で、これから読み込みを始める印。 */
  const minePending = useRef(false);
  /** 初期読み込み（?view=mine）で一覧を取得済みであることを示す印。最初の描画で一度だけ消費する。 */
  const mineLoadedByInit = useRef(false);
  /** 今の一覧画面で、最新の予約一覧が失敗なく読み終わっているか。 */
  const mineLoadedRef = useRef(false);
  const mineReloadGenRef = useRef(0);
  const cancelledRowsRef = useRef<Map<string, RestaurantCustomerBooking>>(new Map());
  const [cancelling, setCancelling] = useState<RestaurantCustomerBooking | null>(null);

  const [myWaitlists, setMyWaitlists] = useState<CustomerSeatWaitlist[]>([]);
  const [myWaitlistLoading, setMyWaitlistLoading] = useState(false);
  const [myWaitlistError, setMyWaitlistError] = useState<string | null>(null);
  const [myWaitlistActionError, setMyWaitlistActionError] = useState<string | null>(null);
  const [myWaitlistActionNotice, setMyWaitlistActionNotice] = useState<string | null>(null);
  const [removingWaitlist, setRemovingWaitlist] = useState<CustomerSeatWaitlist | null>(null);
  const [removingWaitlistId, setRemovingWaitlistId] = useState<string | null>(null);
  const [waitlistOffer, setWaitlistOffer] = useState<{ id: string; decline: boolean } | null>(null);
  const [myWaitlistNow, setMyWaitlistNow] = useState(() => Date.now());
  const waitlistReloadGenRef = useRef(0);
  const waitlistLoadedStoreRef = useRef<string | null>(null);
  const waitlistRemoveBusyRef = useRef(false);

  if (view !== 'mine') {
    minePending.current = false;
    mineLoadedByInit.current = false;
    mineLoadedRef.current = false;
  }

  useLayoutEffect(() => {
    if (view !== 'mine') {
      ++mineReloadGenRef.current;
      setMineNotice(null);
    }
  }, [view]);

  // 段や履歴が変わった時は、開いていた取り消し・解除の確認窓や案内シートを閉じる。
  useLayoutEffect(() => {
    setCancelling(null);
    setRemovingWaitlist(null);
    setWaitlistOffer(null);
  }, [requestContext]);

  const resetMineOperation = useCallback(() => {
    waitlistRemoveBusyRef.current = false;
    setRemovingWaitlistId(null);
    if (!minePending.current) {
      mineLoadingRef.current = false;
      setMineLoading(false);
    }
  }, []);

  const applyMineRows = useCallback((rows: RestaurantCustomerBooking[]) => {
    const upcoming = upcomingBookings(rows);
    const serverById = new Map(rows.map((row) => [row.id, row]));
    const merged = [...upcoming];
    for (const [id, fallback] of cancelledRowsRef.current) {
      if (merged.some((row) => row.id === id)) continue;
      const fromServer = serverById.get(id);
      merged.push(fromServer ? { ...fromServer, status: 'cancelled' } : fallback);
    }
    merged.sort((a, b) => a.startsAt.localeCompare(b.startsAt));
    mineRef.current = merged;
    mineLoadedRef.current = true;
    mineRefreshFailedRef.current = false;
    setMine(merged);
    setMineRefreshFailed(false);
  }, []);

  const loadMine = useCallback(async (s: Store, isLive?: () => boolean) => {
    const gen = ++mineReloadGenRef.current;
    const r = await restaurantBookingApi.mine(s.id);
    if (gen !== mineReloadGenRef.current || (isLive && !isLive())) return;
    applyMineRows(r.data);
  }, [applyMineRows]);

  const loadWaitlists = useCallback(async (s: Store, options?: { silent?: boolean; isLive?: () => boolean }) => {
    const gen = ++waitlistReloadGenRef.current;
    waitlistLoadedStoreRef.current = s.id;
    if (!options?.silent) {
      setMyWaitlistLoading(true);
      setMyWaitlistError(null);
    }
    try {
      const r = await api.seatWaitlists({ active: true, storeId: s.id });
      if (gen !== waitlistReloadGenRef.current || (options?.isLive && !options.isLive())) return;
      if (!r || !Array.isArray(r.waitlist)) throw new Error('Invalid seat waitlist response');
      setMyWaitlists(r.waitlist);
      setMyWaitlistNow(Date.now());
      setMyWaitlistError(null);
    } catch (e) {
      if (gen !== waitlistReloadGenRef.current || (options?.isLive && !options.isLive())) return;
      logFailure('seat-waitlist-mine', e);
      if (!options?.silent) {
        setMyWaitlistError('空いたら知らせるの登録を読み込めませんでした。もう一度お試しください。');
      }
    } finally {
      if (gen === waitlistReloadGenRef.current && !options?.silent && (!options?.isLive || options.isLive())) {
        setMyWaitlistLoading(false);
      }
    }
  }, []);

  const beginInitialMineLoad = useCallback(() => {
    mineLoadedByInit.current = false;
    mineLoadedRef.current = false;
  }, []);

  const markInitialMineLoaded = useCallback(() => {
    mineLoadedByInit.current = true;
  }, []);

  const invalidateWaitlists = useCallback(() => {
    waitlistLoadedStoreRef.current = null;
  }, []);

  useEffect(() => {
    if (view === 'mine' && store && waitlistLoadedStoreRef.current !== store.id) {
      void loadWaitlists(store);
    }
  }, [view, store, loadWaitlists]);

  useEffect(() => {
    if (view !== 'mine' || !myWaitlists.some((w) => w.status === 'invited')) return;
    const timer = window.setInterval(() => setMyWaitlistNow(Date.now()), 15_000);
    return () => window.clearInterval(timer);
  }, [view, myWaitlists]);

  /** 予約の一覧の段へ進む。読み込みは一覧の段になった描画の effect で始まる。 */
  function openMine() {
    if (!store || mineLoadingRef.current) return;
    mineLoadingRef.current = true;
    minePending.current = true;
    mineLoadedByInit.current = false;
    mineLoadedRef.current = false;
    mineRefreshFailedRef.current = false;
    setMineLoading(true);
    cancelledRowsRef.current.clear();
    mineRef.current = [];
    setMine([]);
    setMineRefreshFailed(false);
    setMineNotice(null);
    setMyWaitlistActionError(null);
    setMyWaitlistActionNotice(null);
    setError(null);
    setView('mine');
    void loadWaitlists(store);
  }

  /** 一覧の取得と反映。世代番号で順序を守り、後から届いた古い一覧の返事で新しい一覧を上書きしない。 */
  const fetchMineView = useCallback(async (
    s: Store,
    options: { retry: boolean; isLive: () => boolean },
  ): Promise<boolean> => {
    const gen = ++mineReloadGenRef.current;
    const active = () => gen === mineReloadGenRef.current && options.isLive();
    mineLoadingRef.current = true;
    mineLoadedRef.current = false;
    mineRefreshFailedRef.current = false;
    setMineLoading(true);
    setMineRefreshFailed(false);
    setError(null);
    try {
      const r = await restaurantBookingApi.mine(s.id);
      if (!active()) return false;
      applyMineRows(r.data);
      return true;
    } catch (e) {
      if (!active()) return false;
      mineLoadedRef.current = false;
      logFailure('seat-mine', e);
      if (options.retry && mineRef.current.length > 0) {
        mineRefreshFailedRef.current = true;
        setMineRefreshFailed(true);
      } else {
        setError('ご予約を読み込めませんでした。電波のよいところで、もう一度お試しください。');
      }
      return false;
    } finally {
      if (active()) {
        mineLoadingRef.current = false;
        setMineLoading(false);
      }
    }
  }, [applyMineRows, setError]);

  /** 一覧を読む操作。読み込み中の表示・失敗の文・届いた一覧は、その操作が今の操作である時だけ出す。 */
  async function loadMineView(s: Store, retry: boolean) {
    const currentOps = opsRef.current;
    const op = currentOps.begin();
    await fetchMineView(s, { retry, isLive: () => currentOps.isCurrent(op) });
  }

  /** 照合の結果が決まった後の一覧の再取得。返却・期限切れの仮押さえは先に一覧から除き、新しい世代で取得する。 */
  const reloadMineAfterVerify = useCallback(async (
    s: Store,
    options: { dropPendingId?: string; isLive: () => boolean },
  ): Promise<boolean> => {
    if (options.dropPendingId) {
      cancelledRowsRef.current.delete(options.dropPendingId);
      const filtered = mineRef.current.filter(
        (row) => !(row.id === options.dropPendingId && row.status === 'pending'),
      );
      if (filtered.length !== mineRef.current.length) {
        mineRef.current = filtered;
        setMine(filtered);
      }
    }
    return fetchMineView(s, { retry: mineRef.current.length > 0, isLive: options.isLive });
  }, [fetchMineView]);

  // 一覧の段を開いた時（ボタン・端末の戻る／進む）に一覧を読む。初期読み込みで取得済みの初回だけは重複して読まない。
  useEffect(() => {
    if (loadState !== 'ready' || !store || view !== 'mine') return;
    if (mineLoadedByInit.current) {
      mineLoadedByInit.current = false;
      return;
    }
    minePending.current = false;
    void loadMineView(store, false);
  }, [loadState, store, view, popGeneration]); // eslint-disable-line react-hooks/exhaustive-deps

  async function retryMine() {
    if (!store || mineLoadingRef.current) return;
    setError(null);
    mineRefreshFailedRef.current = false;
    setMineRefreshFailed(false);
    await loadMineView(store, true);
  }

  async function doCancel() {
    const currentOps = opsRef.current;
    if (!store || !cancelling || currentOps.busyRef.current) return;
    const targetBooking = cancelling;
    const op = currentOps.begin();
    ++mineReloadGenRef.current;
    currentOps.hold(op, 'cancel');
    setError(null);
    mineRefreshFailedRef.current = false;
    setMineRefreshFailed(false);
    let cancelledRow: RestaurantCustomerBooking;
    try {
      const res = await restaurantBookingApi.cancel(targetBooking.id, targetBooking.version);
      cancelledRow = { ...targetBooking, ...(res?.data ?? {}), status: 'cancelled' };
    } catch (e) {
      logFailure('seat-cancel', e);
      if (currentOps.release(op)) setError(seatErrorMessage(e));
      return;
    }
    if (!currentOps.isCurrent(op)) return;
    cancelledRowsRef.current.set(targetBooking.id, cancelledRow);
    setCancelling(null);
    const updated = mineRef.current.map((row) => (row.id === targetBooking.id ? cancelledRow : row));
    mineRef.current = updated;
    setMine(updated);
    currentOps.release(op);

    const gen = ++mineReloadGenRef.current;
    void restaurantBookingApi.mine(store.id).then(
      (r) => {
        if (gen !== mineReloadGenRef.current || !currentOps.isCurrent(op)) return;
        applyMineRows(r.data);
      },
      (e) => {
        if (gen !== mineReloadGenRef.current || !currentOps.isCurrent(op)) return;
        logFailure('seat-mine', e);
        mineLoadedRef.current = false;
        mineRefreshFailedRef.current = true;
        setMineRefreshFailed(true);
      },
    );
  }

  async function doRemoveWaitlist() {
    const currentOps = opsRef.current;
    if (!store || !removingWaitlist || waitlistRemoveBusyRef.current || currentOps.busyRef.current) return;
    const targetItem = removingWaitlist;
    const op = currentOps.begin();
    waitlistRemoveBusyRef.current = true;
    currentOps.hold(op, 'unwaitlist');
    setRemovingWaitlist(null);
    setRemovingWaitlistId(targetItem.id);
    setMyWaitlistActionError(null);
    setMyWaitlistActionNotice(null);
    ++waitlistReloadGenRef.current;
    setMyWaitlists((prev) => prev.filter((w) => w.id !== targetItem.id));

    try {
      await api.cancelSeatWaitlist(targetItem.id);
      if (!currentOps.isCurrent(op)) return;
      if (currentOps.release(op)) {
        waitlistRemoveBusyRef.current = false;
        setRemovingWaitlistId(null);
      }
      void loadWaitlists(store, { silent: true, isLive: () => currentOps.isCurrent(op) });
    } catch (e) {
      if (!currentOps.isCurrent(op)) return;
      const status = (e as { status?: number }).status;
      if (status === 404) {
        const latest = await api.seatWaitlists(targetItem.id).catch(() => null);
        if (!currentOps.isCurrent(op)) return;
        const own = latest?.waitlist?.find((w) => w.id === targetItem.id);
        if (own?.status === 'converted') {
          setMyWaitlistActionNotice('この待ちは予約が確定しています。上の予約一覧をご確認ください。');
          void loadMine(store, () => currentOps.isCurrent(op)).catch((err) => logFailure('seat-mine', err));
        } else if (own && (own.status === 'cancelled' || own.status === 'finished')) {
          setMyWaitlistActionNotice('この登録はすでに終了しています。');
        } else {
          logFailure('seat-waitlist-cancel', e);
          setMyWaitlists((prev) => (prev.some((w) => w.id === targetItem.id) ? prev : [...prev, targetItem]));
          setMyWaitlistActionError('登録を外せませんでした。通信を確認して、もう一度お試しください。');
        }
      } else {
        logFailure('seat-waitlist-cancel', e);
        setMyWaitlists((prev) => (prev.some((w) => w.id === targetItem.id) ? prev : [...prev, targetItem]));
        setMyWaitlistActionError('登録を外せませんでした。通信を確認して、もう一度お試しください。');
      }
      if (currentOps.release(op)) {
        waitlistRemoveBusyRef.current = false;
        setRemovingWaitlistId(null);
      }
    }
  }

  /** 今の一覧を読み終えて失敗が無く、確定済みとして画面に出ている予約 ID の集合。 */
  function confirmedIdsSeen(): ReadonlySet<string> {
    if (
      viewRef.current !== 'mine' ||
      mineLoadingRef.current ||
      minePending.current ||
      !mineLoadedRef.current ||
      mineRefreshFailedRef.current
    ) {
      return new Set();
    }
    return new Set(mineRef.current.filter((row) => row.status === 'confirmed').map((row) => row.id));
  }

  function clearMineForNewBooking() {
    cancelledRowsRef.current.clear();
    mineRefreshFailedRef.current = false;
    setMineRefreshFailed(false);
    setMineNotice(null);
  }

  return {
    mine,
    mineLoading,
    mineLoadingRef,
    mineRefreshFailed,
    mineNotice,
    setMineNotice,
    cancelling,
    setCancelling,
    myWaitlists,
    myWaitlistLoading,
    myWaitlistError,
    myWaitlistActionError,
    setMyWaitlistActionError,
    myWaitlistActionNotice,
    setMyWaitlistActionNotice,
    removingWaitlist,
    setRemovingWaitlist,
    removingWaitlistId,
    waitlistOffer,
    setWaitlistOffer,
    myWaitlistNow,
    resetMineOperation,
    applyMineRows,
    loadMine,
    loadWaitlists,
    beginInitialMineLoad,
    markInitialMineLoaded,
    invalidateWaitlists,
    openMine,
    retryMine,
    reloadMineAfterVerify,
    doCancel,
    doRemoveWaitlist,
    confirmedIdsSeen,
    clearMineForNewBooking,
  };
}
