import { useEffect, useRef, useState, type RefObject } from 'react';
import type { RestaurantCustomerBooking } from '@line-crm/shared';
import { seatErrorMessage } from '../../lib/seat-reserve.js';
import { SEAT_UNCONFIRMED_TEXT, forgetUnconfirmedHold, hasStoredUnconfirmedHold, prepareUnconfirmedKey, readHold, rememberUnconfirmedHold, rememberUnconfirmedHoldNow, storedUnconfirmedHold, type HoldCheck } from '../../lib/seat-unconfirmed.js';

/** 席の予約の画面から受け取る物（状態の書き換えと、席を返す口）。 */
type SeatUnconfirmedDeps = {
  store: { id: string } | null;
  ready: boolean;
  /** 予約の一覧で開いた時は、照合で受付済みでも一覧のまま。 */
  showMine: boolean;
  busyRef: RefObject<boolean>;
  requestId: RefObject<string | null>;
  setBusy: (value: boolean) => void;
  setSubmittingKind: (value: 'check' | null) => void;
  setError: (value: string | null) => void;
  setHold: (value: RestaurantCustomerBooking | null) => void;
  setExpired: (value: boolean) => void;
  setDoneNotice: (value: string | null) => void;
  setResult: (value: { booking: RestaurantCustomerBooking; changed: boolean }) => void;
  showDone: () => void;
  /** 席を返す。お店が取り消し済みと答えた時だけ true（409・5xx・通信断・形の違う返事は false）。 */
  queueRelease: (id: string, version: number) => Promise<boolean>;
};

/**
 * 席の予約で、確定の結果が分からない間の扱い（状態の決め方は lib/seat-unconfirmed.ts）。
 *
 * 新しい仮押さえを作ってよいかは holdGate の1か所で決める。門が開くのは、端末の控えの読み取りが終わっていて、
 *   (a) 確かめられていない予約が無い、(b) 照合して取り消し済み・期限切れと分かった、(c) 仮押さえを返せたとお店が答えた
 * のどれかの時だけ。読み取り中・照合中・返せなかった（409・5xx・通信断・形の違う返事）時は閉じたまま。
 * 返せなかった時は読み直し、受付済みなら受け付けましたへ進む。
 * 確定を送る前に控えを書くので、送っている間に戻る・閉じる・画面が変わっても、次の仮押さえの前に必ず照合する。
 */
export function useSeatUnconfirmed(deps: SeatUnconfirmedDeps) {
  const { store, busyRef, requestId, setBusy, setSubmittingKind, setError, setHold, setExpired } = deps;
  /** 確かめられていない hold.id（確定を送っている間も入る）。 */
  const unconfirmedRef = useRef<string | null>(null);
  /** 画面に「確かめられていない」を出している hold.id（送っている間は出さない）。 */
  const [unconfirmedId, setUnconfirmedId] = useState<string | null>(null);
  /** 端末の控えの読み取りと、開いた時の照合（店ごと）。終わるまで門は閉じている。 */
  const reading = useRef<{ storeId: string; done: Promise<void>; finished: boolean; showedDone: boolean } | null>(null);

  function setUnconfirmed(storeId: string, id: string | null) {
    const prev = unconfirmedRef.current;
    unconfirmedRef.current = id;
    setUnconfirmedId(id);
    if (id) void rememberUnconfirmedHold(storeId, id);
    else if (prev) void forgetUnconfirmedHold(storeId, prev);
  }

  /** 受付済みと確かめられた：受付済みの画面へ（2件目は作らない）。 */
  function showConfirmed(row: RestaurantCustomerBooking, notice: string | null) {
    deps.setDoneNotice(notice);
    deps.setResult({ booking: row, changed: false });
    dropHold();
    setError(null);
    deps.showDone();
  }

  /** 仮押さえを画面から外す（返すのは呼ぶ側）。 */
  function dropHold() {
    setHold(null);
    setExpired(false);
    requestId.current = null;
  }

  /** 照合の間は「ご予約を確かめています…」だけを出す（失敗の文は結果が出てから選ぶ）。 */
  async function checking<T>(run: () => Promise<T>, fallback: T): Promise<T> {
    if (busyRef.current) return fallback;
    busyRef.current = true;
    setBusy(true);
    setSubmittingKind('check');
    try {
      return await run();
    } finally {
      busyRef.current = false;
      setBusy(false);
      setSubmittingKind(null);
    }
  }

  /** まだ仮押さえ：お店の今の版で返す。返せなければ読み直す（その間に受け付けた恐れ。まだ仮押さえなら門は閉じたまま）。 */
  async function releaseOrReread(storeId: string, check: Extract<HoldCheck, { kind: 'held' }>, id: string): Promise<HoldCheck> {
    if (await deps.queueRelease(check.row.id, check.row.version)) return { kind: 'cancelled', row: check.row };
    return readHold(storeId, id);
  }

  /**
   * 照合の結果で門を開けるか決める。受付済み：'done' なら受け付けましたへ（閉じる）、'continue'（一覧で見た後）なら開く。
   * 取り消し済み・期限切れ・返せた：開く。読めない・返せない：閉じて「前のご予約が入っている可能性」。
   */
  function applyCheck(storeId: string, id: string, check: HoldCheck, onConfirmed: 'done' | 'continue'): boolean {
    if (check.kind === 'unknown' || check.kind === 'held') {
      unconfirmedRef.current = id;
      setUnconfirmedId(id);
      setError(SEAT_UNCONFIRMED_TEXT.blocked);
      return false;
    }
    setUnconfirmed(storeId, null);
    setError(null);
    if (check.kind === 'confirmed' && onConfirmed === 'done') {
      showConfirmed(check.row, null);
      return false;
    }
    dropHold();
    return true;
  }

  /** 端末の控えを読み、あれば開いた時に照合する（店ごとに1回）。 */
  function ensureReading(storeId: string): Promise<void> {
    if (reading.current?.storeId === storeId) return reading.current.done;
    // 別の店の画面へ替わった：前の店の確かめられていない予約は、この店の門に持ち込まない（控えは端末に残る）。
    if (reading.current) {
      unconfirmedRef.current = null;
      setUnconfirmedId(null);
    }
    void prepareUnconfirmedKey(storeId);
    // 端末に控えが1つも無ければ、その場で読み終わり（門は待たずに開く）。
    const entry = { storeId, done: Promise.resolve(), finished: !hasStoredUnconfirmedHold(), showedDone: false };
    reading.current = entry;
    if (entry.finished) return entry.done;
    entry.done = (async () => {
      // 読み終わるまで門は閉じているので、この間に新しい仮押さえ・確定は始まらない。
      const id = await storedUnconfirmedHold(storeId);
      if (!id || reading.current !== entry) return;
      unconfirmedRef.current = id;
      setUnconfirmedId(id);
      let check = await readHold(storeId, id);
      if (check.kind === 'held') check = await releaseOrReread(storeId, check, id);
      // 照合の間に別の店の画面へ替わっていたら、古い結果でその画面を動かさない。
      if (reading.current !== entry) return;
      if (check.kind === 'unknown' || check.kind === 'held') return;
      setUnconfirmed(storeId, null);
      if (check.kind === 'confirmed' && !deps.showMine) {
        entry.showedDone = true;
        showConfirmed(check.row, null);
      }
    })().finally(() => { entry.finished = true; });
    return entry.done;
  }

  /**
   * 新しい仮押さえを作ってよいか（仮押さえを作る呼び出しは必ずここを通す）。
   * onConfirmed：受付済みだった時に受け付けましたへ進む（'done'）か、一覧で見た後なので続ける（'continue'）か。
   * 照合が要らず開いている時は、待たずにその場で true を返す（押した直後に送る・二度押しを防ぐ）。
   */
  function holdGate(onConfirmed: 'done' | 'continue' = 'done'): true | Promise<boolean> {
    const current = store;
    if (!current) return Promise.resolve(false);
    const pending = ensureReading(current.id);
    const entry = reading.current;
    if (entry?.finished && !unconfirmedRef.current) return true;
    const waited = !entry?.finished;
    return checking(async () => {
      await pending;
      // 待っている間の照合で受付済みと分かり、受け付けましたを出した：その押下では仮押さえを作らない。
      if (waited && entry?.showedDone) return false;
      const id = unconfirmedRef.current;
      if (!id) return true;
      let check = await readHold(current.id, id);
      if (check.kind === 'held') check = await releaseOrReread(current.id, check, id);
      return applyCheck(current.id, id, check, onConfirmed);
    }, false);
  }

  /** 確認の画面の「もう一度確かめる」（時間切れの時も）。確認の画面に留まったまま、その予約を読み直す。 */
  async function recheck() {
    const id = unconfirmedRef.current;
    const current = store;
    if (!current || !id) return;
    await checking(async () => {
      setError(null);
      const check = await readHold(current.id, id);
      afterConfirmCheck(current.id, id, check, null);
    }, undefined);
  }

  /**
   * 確定のすぐ後・「もう一度確かめる」の照合の結果を、確認の画面に出す。
   * 受付済み → 受け付けました。まだ仮押さえ → 今の版・期限で持ち直し、入力を残したまま押し直せる。
   * 取り消し済み・期限切れ → 押せない知らせ。読めない → 確認できません（unknownText があればそれ）。
   */
  function afterConfirmCheck(storeId: string, id: string, check: HoldCheck, confirmedNotice: string | null, unknownText: string = SEAT_UNCONFIRMED_TEXT.unknown) {
    if (check.kind === 'unknown') {
      unconfirmedRef.current = id;
      setUnconfirmedId(id);
      setError(unknownText);
      return;
    }
    setUnconfirmed(storeId, null);
    if (check.kind === 'confirmed') showConfirmed(check.row, confirmedNotice);
    else if (check.kind === 'held') {
      setHold(check.row);
      setExpired(false);
      setError(seatErrorMessage({}));
    } else {
      setExpired(true);
      setError(SEAT_UNCONFIRMED_TEXT[check.kind]);
    }
  }

  /**
   * 確定を送る前に控える（送っている間に戻る・閉じても、次の仮押さえの前・開いた時に照合する）。画面にはまだ出さない。
   * 鍵が先に作ってあればその場で書き終わり true（待たずに送る）。無ければ書き終わるまで待つ。
   */
  function rememberBeforeSend(holdId: string): true | Promise<void> {
    unconfirmedRef.current = holdId;
    if (!store || rememberUnconfirmedHoldNow(store.id, holdId)) return true;
    return rememberUnconfirmedHold(store.id, holdId);
  }

  // 開いた時：この店・この本人の確かめられていない仮押さえが端末に控えてあれば、先に照合する。
  useEffect(() => {
    if (deps.ready && store) void ensureReading(store.id);
  }, [deps.ready, store]); // eslint-disable-line react-hooks/exhaustive-deps

  return { unconfirmedRef, unconfirmedId, setUnconfirmed, showConfirmed, holdGate, recheck, afterConfirmCheck, rememberBeforeSend };
}
