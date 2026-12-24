import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import type { RestaurantCustomerBooking } from '@line-crm/shared';
import { seatErrorMessage } from '../../lib/seat-reserve.js';
import type { SeatOperations } from './use-seat-operation.js';
import { SEAT_UNCONFIRMED_TEXT, SEAT_UNCONFIRMED_TTL_MS, forgetUnconfirmedHold, readHold, rememberUnconfirmedHold, rememberUnconfirmedHoldNow, storedUnconfirmedEntry, type HoldCheck } from '../../lib/seat-unconfirmed.js';

/** 席の予約の画面から受け取る物（状態の書き換えと、席を返す口）。 */
type SeatUnconfirmedDeps = {
  store: { id: string } | null;
  ready: boolean;
  /** 今の段。開いた時の照合は、始めた時の段のままの時だけ画面を動かす（予約の一覧で開いた時は一覧のまま）。 */
  view: string;
  /** 今の操作（照合の busy もその操作の物）。 */
  ops: Pick<SeatOperations<'check'>, 'begin' | 'isCurrent' | 'hold' | 'release' | 'busyRef'>;
  requestId: RefObject<string | null>;
  setError: (value: string | null) => void;
  setHold: (value: RestaurantCustomerBooking | null) => void;
  setExpired: (value: boolean) => void;
  setDoneNotice: (value: string | null) => void;
  setResult: (value: { booking: RestaurantCustomerBooking; changed: boolean }) => void;
  showDone: () => void;
  /** 席を返す（席を早く空けるためだけ。返事は門に使わない）。 */
  queueRelease: (id: string, version: number) => Promise<void>;
};

/** 確かめられていない予約の控え（1つの店の画面の中）。番号は書くたびに進む。expiresAt は最初に控えた時から24時間で、延ばさない。 */
export type SeatControl = { readonly storeId: string; readonly holdId: string; readonly expiresAt: number; readonly seq: number };

/**
 * 席の予約で、確定の結果が分からない間の扱い（状態の決め方は lib/seat-unconfirmed.ts）。
 *
 * 画面は店（token）ごとに作り直す（seat-reserve.tsx の key）。この入れ物は1つの店だけを扱い、前の店の状態を持ち越さない。
 * 照合・返却・送信の返事が控えと画面に効くのは live の時だけ：この画面が生きていて、始めた時の控えの番号が今の番号と同じで、
 * 始めた操作が今の操作（use-seat-operation.ts。段・URL が変われば終わる）の時。終わった操作の照合は控えを残し、次の門でもう一度照合する。
 * 新しい仮押さえを作ってよいかは holdGate の1か所で決める。控えが無ければ開いている。控えがある時に開くのは、
 * お店がその hold.id について取り消し済み（status）か期限切れ（holdState）と返した時と、控えの24時間が過ぎた時だけ。
 * まだ仮押さえなら返してから読み直す。返した返事（成功・409 など）では決めない。端末の時計で予約の期限は決めない。
 * 端末へ控えを書くのは確定を送る前の1か所だけ。控えが解けるまで新しい仮押さえは作らないので、1つの店・本人に控えは1つ。
 */
export function useSeatUnconfirmed(deps: SeatUnconfirmedDeps) {
  const { store, ops, requestId, setError, setHold, setExpired } = deps;
  const controlRef = useRef<SeatControl | null>(null);
  const seq = useRef(0);
  const alive = useRef(true);
  /** 画面に「確かめられていない」を出している hold.id（送っている間・持ち直しの後は出さない）。 */
  const [unconfirmedId, setUnconfirmedId] = useState<string | null>(null);
  /** 端末の控えの読み取りと、開いた時の照合。終わるまで門は閉じている。 */
  const reading = useRef<{ done: Promise<void>; finished: boolean; showedDone: boolean } | null>(null);
  const viewNow = useRef(deps.view);
  viewNow.current = deps.view;
  /** 段が動いた回数（戻ってから進んで同じ段に戻った時も進む）。開いた時の照合は、一度も段が動いていない時だけ効かせる。 */
  const viewMoves = useRef(0);
  useLayoutEffect(() => { viewMoves.current++; }, [deps.view]);

  /** 控え（画面の中）を書き換える唯一の関数。書くたびに番号が進み、前の番号を持つ返事は効かなくなる。null で解き、端末の控えも消す。 */
  function setControl(next: Omit<SeatControl, 'seq'> | null) {
    const prev = controlRef.current;
    controlRef.current = next && { storeId: next.storeId, holdId: next.holdId, expiresAt: next.expiresAt, seq: ++seq.current };
    if (!next && prev) void forgetUnconfirmedHold(prev.storeId, prev.holdId);
  }

  /** 今の控えの番号を進める（前の照合・送信の返事はこれで効かなくなる）。端末へは書かない。 */
  function restamp(): SeatControl | null {
    if (controlRef.current) setControl(controlRef.current);
    return controlRef.current;
  }

  /** 返事を控えと画面に効かせてよいか（唯一の判定）。この画面が生きていて、始めた時の控えの番号が今の番号と同じで、op が今の操作の時だけ（op が無いのは開いた時の照合）。 */
  const live = (c: SeatControl, op?: number) => alive.current && controlRef.current?.seq === c.seq && (op === undefined || ops.isCurrent(op));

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
    setControl(null);
    setUnconfirmedId(null);
  }

  /** 照合の間は「ご予約を確かめています…」だけを出す（失敗の文は結果が出てから選ぶ）。busy は操作 op の物。 */
  async function checking<T>(op: number, run: () => Promise<T>, fallback: T): Promise<T> {
    if (!ops.hold(op, 'check')) return fallback;
    try {
      return await run();
    } finally {
      ops.release(op);
    }
  }

  /**
   * その控えの hold.id をお店に読み直す。release なら、まだ仮押さえの時は返してから読み直す（返した返事は見ない）。
   * 待っている間に控えが変わった・操作 op が終わったら null（その返事は捨て、控えは残す）。
   */
  async function verify(c: SeatControl, release: boolean, op?: number): Promise<HoldCheck | null> {
    if (!live(c, op)) return null;
    let check = await readHold(c.storeId, c.holdId);
    if (release && check.kind === 'held' && live(c, op)) {
      await deps.queueRelease(check.row.id, check.row.version);
      if (live(c, op)) check = await readHold(c.storeId, c.holdId);
    }
    return live(c, op) ? check : null;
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

  /**
   * 端末の控えを読み、あれば開いた時に照合する（1回だけ）。開いた時の段のままなら、受付済みは受け付けましたへ（予約の一覧で開いた時は一覧のまま）。
   * 照合の間に段が動いていたら（戻ってから進んで同じ段に戻った時も）、結果は効かせず控えを残す（次の門でもう一度照合する）。
   */
  function ensureReading(storeId: string): Promise<void> {
    if (reading.current) return reading.current.done;
    const entry = { done: Promise.resolve(), finished: false, showedDone: false };
    reading.current = entry;
    const openedOn = viewNow.current;
    const movesAtOpen = viewMoves.current;
    entry.done = (async () => {
      const stored = await storedUnconfirmedEntry(storeId);
      if (!stored) return;
      setControl({ storeId, ...stored });
      const c = controlRef.current!;
      setUnconfirmedId(stored.holdId);
      const check = await verify(c, true);
      if (!check || check.kind === 'unknown' || check.kind === 'held' || viewMoves.current !== movesAtOpen) return;
      settle();
      if (check.kind !== 'confirmed' || openedOn === 'mine') return;
      entry.showedDone = true;
      showConfirmed(check.row, null);
    })().finally(() => { entry.finished = true; });
    return entry.done;
  }

  /**
   * 新しい仮押さえを作ってよいか（仮押さえを作る呼び出しは必ずここを通す）。
   * onConfirmed：受付済みだった時に受け付けましたへ進む（'done'）か、一覧で見た後なので続ける（'continue'）か。
   * 控えが無く読み終わっている時は、待たずにその場で true を返す（押した直後に送る・二度押しを防ぐ）。
   * op は呼ぶ側が begin で取った操作。照合の途中で段を離れた（op が終わった）ら、控えを残して false。
   */
  function holdGate(onConfirmed: 'done' | 'continue', op: number): true | Promise<boolean> {
    if (!store) return Promise.resolve(false);
    const pending = ensureReading(store.id);
    const entry = reading.current!;
    // 控えの24時間が過ぎた：端末の控えと同じく、それ以上は閉じない。
    if (controlRef.current && Date.now() >= controlRef.current.expiresAt) settle();
    if (entry.finished && !controlRef.current) return true;
    const waited = !entry.finished;
    return checking(op, async () => {
      await pending;
      // 待っている間に段を離れた・画面を閉じた・照合で受付済みと分かり受け付けましたを出した：その押下では作らない。
      if (!alive.current || !ops.isCurrent(op) || (waited && entry.showedDone)) return false;
      const c = restamp();
      if (!c) return true;
      const check = await verify(c, true, op);
      return check ? applyGate(c, check, onConfirmed) : false;
    }, false);
  }

  /** 確認の画面の「もう一度確かめる」（時間切れの時も）。確認の画面に留まったまま、その予約を読み直す。 */
  async function recheck() {
    if (!controlRef.current || ops.busyRef.current) return;
    const op = ops.begin();
    await checking(op, async () => {
      const c = restamp();
      if (!c) return;
      setError(null);
      const check = await verify(c, false, op);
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
   * 端末へ書くのはここだけ。同じ hold.id の送り直しは最初の期限のまま（期限を過ぎていれば書かない）。
   * 返す control は、この送信の返事が効くかを確かめるのに使う。written が true でなければ書き終わるまで待つ。
   */
  function rememberBeforeSend(holdId: string): { control: SeatControl | null; written: Promise<void> | true } {
    if (!store) return { control: null, written: true };
    const prev = controlRef.current;
    const expiresAt = prev?.holdId === holdId ? prev.expiresAt : Date.now() + SEAT_UNCONFIRMED_TTL_MS;
    setControl({ storeId: store.id, holdId, expiresAt });
    const written = rememberUnconfirmedHoldNow(store.id, holdId, expiresAt) || rememberUnconfirmedHold(store.id, holdId, expiresAt);
    return { control: controlRef.current, written };
  }

  // 開いた時：この店・この本人の確かめられていない仮押さえが端末に控えてあれば、先に照合する。
  useEffect(() => {
    if (deps.ready && store) void ensureReading(store.id);
  }, [deps.ready, store]); // eslint-disable-line react-hooks/exhaustive-deps
  // 画面を閉じた後（店を替えた時も）に届いた返事は、控えにも画面にも効かせない。
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);

  return { controlRef, unconfirmedId, live, settle, showConfirmed, holdGate, recheck, verify, afterConfirmCheck, rememberBeforeSend };
}
