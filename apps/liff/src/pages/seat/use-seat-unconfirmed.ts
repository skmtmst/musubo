import { useEffect, useRef, useState, type RefObject } from 'react';
import type { RestaurantCustomerBooking } from '@line-crm/shared';
import { seatErrorMessage } from '../../lib/seat-reserve.js';
import { getLineUserId } from '../../lib/liff-auth.js';
import { SEAT_UNCONFIRMED_TEXT, forgetUnconfirmedHold, prepareUnconfirmedKey, readHold, rememberUnconfirmedHold, rememberUnconfirmedHoldNow, storedUnconfirmedHold, type HoldCheck } from '../../lib/seat-unconfirmed.js';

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
  /** 席を返す（席を早く空けるためだけ。返事は門に使わない）。 */
  queueRelease: (id: string, version: number) => Promise<void>;
};

/** 確かめられていない予約の控え。店・本人・hold.id・番号（書くたびに進む）が全部同じ返事だけが、控えと画面に効く。 */
export type SeatControl = { readonly storeId: string; readonly owner: string; readonly holdId: string; readonly seq: number };

/**
 * 席の予約で、確定の結果が分からない間の扱い（状態の決め方は lib/seat-unconfirmed.ts）。
 *
 * 新しい仮押さえを作ってよいかは holdGate の1か所で決める。控えが無ければ開いている。控えがある時に開くのは、
 * お店がその hold.id について取り消し済み（status）か期限切れ（holdState）と返した時だけ。
 * まだ仮押さえなら返してから読み直す。返した返事（成功・409 など）では決めない。端末の時計でも決めない。
 * 控えは確定を送る前に書く。控えを書き換えるのは writeControl だけで、控えが解けるまで新しい仮押さえは作らないので、
 * 1つの店・本人に控えは1つ。
 */
export function useSeatUnconfirmed(deps: SeatUnconfirmedDeps) {
  const { store, busyRef, requestId, setBusy, setSubmittingKind, setError, setHold, setExpired } = deps;
  const controlRef = useRef<SeatControl | null>(null);
  const seq = useRef(0);
  /** 画面に「確かめられていない」を出している hold.id（送っている間・持ち直しの後は出さない）。 */
  const [unconfirmedId, setUnconfirmedId] = useState<string | null>(null);
  /** 端末の控えの読み取りと、開いた時の照合（店ごと）。終わるまで門は閉じている。 */
  const reading = useRef<{ storeId: string; done: Promise<void>; finished: boolean; showedDone: boolean } | null>(null);
  /** 照合の busy の持ち主（後から始まった照合が持つ）。 */
  const op = useRef(0);

  /**
   * 控えを書き換える唯一の関数。書くたびに番号が進み、前の番号を持つ返事は効かなくなる。
   * null で解く（keepStored なら端末の控えは残す＝別の店の画面へ替わった時）。端末への書き込みが終わる時を返す。
   */
  function writeControl(next: { storeId: string; holdId: string } | null, keepStored = false): Promise<void> | true {
    const prev = controlRef.current;
    if (!next) {
      controlRef.current = null;
      if (prev && !keepStored) void forgetUnconfirmedHold(prev.storeId, prev.holdId);
      return true;
    }
    let owner = '';
    try { owner = getLineUserId(); } catch { /* 本人が分からない時は画面の中だけ */ }
    controlRef.current = { storeId: next.storeId, holdId: next.holdId, owner, seq: ++seq.current };
    return rememberUnconfirmedHoldNow(next.storeId, next.holdId) || rememberUnconfirmedHold(next.storeId, next.holdId);
  }

  /** 今の控えの番号を進める（前の照合・送信の返事はこれで効かなくなる）。 */
  function restamp(): SeatControl | null {
    const c = controlRef.current;
    if (c) writeControl(c);
    return controlRef.current;
  }

  /** その返事の控えが今の控えか。番号は書くたびに変わるので、番号が同じなら店・本人・hold.id も同じ。 */
  const current = (c: SeatControl) => controlRef.current?.seq === c.seq;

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

  /** 控えを解く（お店が受付済み・取り消し済み・期限切れと返した、または確定が通った・断られた）。 */
  function settle() {
    writeControl(null);
    setUnconfirmedId(null);
  }

  /** 照合の間は「ご予約を確かめています…」だけを出す（失敗の文は結果が出てから選ぶ）。 */
  async function checking<T>(run: () => Promise<T>, fallback: T): Promise<T> {
    if (busyRef.current) return fallback;
    const mine = ++op.current;
    busyRef.current = true;
    setBusy(true);
    setSubmittingKind('check');
    try {
      return await run();
    } finally {
      if (op.current === mine) {
        busyRef.current = false;
        setBusy(false);
        setSubmittingKind(null);
      }
    }
  }

  /**
   * その控えの hold.id をお店に読み直す。release なら、まだ仮押さえの時は返してから読み直す（返した返事は見ない）。
   * 待っている間に控えが変わったら null（その返事は捨てる）。
   */
  async function verify(c: SeatControl, release: boolean): Promise<HoldCheck | null> {
    let check = await readHold(c.storeId, c.holdId);
    if (release && check.kind === 'held' && current(c)) {
      await deps.queueRelease(check.row.id, check.row.version);
      if (current(c)) check = await readHold(c.storeId, c.holdId);
    }
    return current(c) ? check : null;
  }

  /**
   * 門の照合の結果。取り消し済み・期限切れ：開く。受付済み：'done' なら受け付けましたへ（閉じる）、'continue'（一覧で見た後）なら開く。
   * まだ仮押さえ（返せなかった）・読めない：閉じて「前のご予約が入っている可能性」。
   */
  function applyGate(c: SeatControl, check: HoldCheck, onConfirmed: 'done' | 'continue'): boolean {
    if (check.kind === 'unknown' || check.kind === 'held') {
      setUnconfirmedId(c.holdId);
      setError(SEAT_UNCONFIRMED_TEXT.blocked);
      return false;
    }
    settle();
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
    // 別の店の画面へ替わった：前の店の控えは、この店の門に持ち込まない（端末には残す）。
    if (reading.current) {
      writeControl(null, true);
      setUnconfirmedId(null);
    }
    const entry = { storeId, done: Promise.resolve(), finished: false, showedDone: false };
    reading.current = entry;
    entry.done = (async () => {
      await prepareUnconfirmedKey(storeId);
      const id = await storedUnconfirmedHold(storeId);
      if (!id || reading.current !== entry) return;
      writeControl({ storeId, holdId: id });
      const c = controlRef.current!;
      setUnconfirmedId(id);
      const check = await verify(c, true);
      if (!check || check.kind === 'unknown' || check.kind === 'held') return;
      settle();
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
   * 控えが無く読み終わっている時は、待たずにその場で true を返す（押した直後に送る・二度押しを防ぐ）。
   */
  function holdGate(onConfirmed: 'done' | 'continue' = 'done'): true | Promise<boolean> {
    const shop = store;
    if (!shop) return Promise.resolve(false);
    const pending = ensureReading(shop.id);
    const entry = reading.current;
    if (entry?.finished && !controlRef.current) return true;
    const waited = !entry?.finished;
    return checking(async () => {
      await pending;
      // 待っている間に店が替わった・照合で受付済みと分かり受け付けましたを出した：その押下では仮押さえを作らない。
      if (reading.current !== entry || (waited && entry?.showedDone)) return false;
      const c = restamp();
      if (!c) return true;
      const check = await verify(c, true);
      return check ? applyGate(c, check, onConfirmed) : false;
    }, false);
  }

  /** 確認の画面の「もう一度確かめる」（時間切れの時も）。確認の画面に留まったまま、その予約を読み直す。 */
  async function recheck() {
    if (!controlRef.current) return;
    await checking(async () => {
      const c = restamp();
      if (!c) return;
      setError(null);
      const check = await verify(c, false);
      if (check) afterConfirmCheck(c, check, null);
    }, undefined);
  }

  /**
   * 確定のすぐ後・「もう一度確かめる」の照合の結果を、確認の画面に出す（控えが今の物の時だけ呼ぶ）。
   * 受付済み → 受け付けました。まだ仮押さえ → 控えは残したまま今の版・期限で持ち直し、入力を残して押し直せる。
   * 取り消し済み・期限切れ → 押せない知らせ。読めない → 確認できません（unknownText があればそれ）。
   */
  function afterConfirmCheck(c: SeatControl, check: HoldCheck, confirmedNotice: string | null, unknownText: string = SEAT_UNCONFIRMED_TEXT.unknown) {
    if (check.kind === 'unknown') {
      setUnconfirmedId(c.holdId);
      setError(unknownText);
      return;
    }
    if (check.kind === 'held') {
      // 先の確定が後から通る恐れが残るので控えは解かない。離れる時は門でもう一度確かめる。
      restamp();
      setUnconfirmedId(null);
      setHold(check.row);
      setExpired(false);
      setError(seatErrorMessage({}));
      return;
    }
    settle();
    if (check.kind === 'confirmed') showConfirmed(check.row, confirmedNotice);
    else {
      setExpired(true);
      setError(SEAT_UNCONFIRMED_TEXT[check.kind]);
    }
  }

  /**
   * 確定を送る前に控える（送っている間に戻る・閉じても、次の仮押さえの前・開いた時に照合する）。画面にはまだ出さない。
   * 返す control は、この送信の返事が効くかを確かめるのに使う。written が true でなければ書き終わるまで待つ。
   */
  function rememberBeforeSend(holdId: string): { control: SeatControl | null; written: Promise<void> | true } {
    if (!store) return { control: null, written: true };
    const written = writeControl({ storeId: store.id, holdId });
    return { control: controlRef.current, written };
  }

  // 開いた時：この店・この本人の確かめられていない仮押さえが端末に控えてあれば、先に照合する。
  useEffect(() => {
    if (deps.ready && store) void ensureReading(store.id);
  }, [deps.ready, store]); // eslint-disable-line react-hooks/exhaustive-deps

  return { controlRef, unconfirmedId, current, settle, showConfirmed, holdGate, recheck, verify, afterConfirmCheck, rememberBeforeSend };
}
