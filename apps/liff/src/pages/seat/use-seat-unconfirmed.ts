import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import type { RestaurantCustomerBooking } from '@line-crm/shared';
import { seatErrorMessage } from '../../lib/seat-reserve.js';
import type { SeatOperations } from './use-seat-operation.js';
import {
  SEAT_UNCONFIRMED_STORAGE_KEY,
  SEAT_UNCONFIRMED_TEXT,
  SEAT_UNCONFIRMED_TTL_MS,
  forgetUnconfirmedHold,
  prepareUnconfirmedHoldOwner,
  readHold,
  rememberUnconfirmedHoldNow,
  storedUnconfirmedEntry,
  storedUnconfirmedEntryNow,
  type HoldCheck,
} from '../../lib/seat-unconfirmed.js';

/** 門の照合で受付済みと分かった時の扱い（'done' は完了画面へ、'continue' はそのまま次へ進む）。 */
export type GateConfirmedPolicy = 'done' | 'continue' | ((holdId: string) => 'done' | 'continue');

/** 席の予約の画面から受け取る物（状態の書き換えと、席を返す口）。 */
type SeatUnconfirmedDeps = {
  store: { id: string } | null;
  ready: boolean;
  /** 今の段。開いた時の照合は、始めた時の段のままの時だけ画面を動かす（予約の一覧で開いた時は一覧のまま）。 */
  view: string;
  /** 端末の戻る・進む（POP）の回数。同じ段の前の履歴へ戻った時も開いた時の照合を効かせない。 */
  popGeneration?: number;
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
  /** 一覧の段で照合が決まった後に予約一覧を再取得する（届いて反映できたら true）。 */
  reloadMineAfterCheck?: (options: { dropPendingId?: string; isLive: () => boolean }) => Promise<boolean>;
  /** 今の一覧を読み終えて失敗が無く、その予約が確定済みとして画面に出ているか。 */
  isConfirmedOnMine?: (holdId: string) => boolean;
  /** 一覧の段で失敗なく読み終わった予約一覧（再試行で確定が出た時に控えを解くきっかけ）。 */
  mineReadyRows?: readonly RestaurantCustomerBooking[] | null;
  /** 一覧の段に出す案内（前の予約が完了していなかった知らせ）。 */
  setMineNotice?: (value: string | null) => void;
};

/** 確かめられていない予約の控え（1つの店の画面の中）。書くたびに新しい物になる。expiresAt は最初に控えた時から24時間で、延ばさない。 */
export type SeatControl = { readonly storeId: string; readonly holdId: string; readonly expiresAt: number };

/**
 * 席の予約で、確定の結果が分からない間の扱い（状態の決め方は lib/seat-unconfirmed.ts）。
 *
 * 画面は店（token）ごとに作り直す（seat-reserve.tsx の key）。この入れ物は1つの店だけを扱い、別の店の状態を持ち越さない。
 * 照合・返却・送信の返事が控えと画面に効くのは live の時だけ：この画面が生きていて、始めた時の控えが今の控えのままで、
 * 始めた操作が今の操作（use-seat-operation.ts。段・URL が変われば終わる）の時。終わった操作の照合は控えを残し、次の門でもう一度照合する。
 * 門が開いた（true）後に段を動かすかは、呼ぶ側が ops.move で決める（返事を画面に効かせる口はそこ1つ）。
 * 新しい仮押さえを作ってよいかは holdGate の1か所で決める。控えが無ければ開いている。控えがある時に開くのは、
 * お店がその hold.id について取り消し済み（status）か期限切れ（holdState）と返した時と、控えの24時間が過ぎた時だけ。
 * まだ仮押さえなら返してから読み直す。返した返事（成功・409 など）では決めない。端末の時計で予約の期限は決めない。
 * 端末へ控えを書くのは確定を送る直前の1か所だけ。控えが解けるまで新しい仮押さえは作らないので、1つの店・本人に控えは1つ。
 */
export function useSeatUnconfirmed(deps: SeatUnconfirmedDeps) {
  const { store, ops, requestId, setError, setHold, setExpired } = deps;
  const controlRef = useRef<SeatControl | null>(null);
  const verifiedConfirmedId = useRef<string | null>(null);
  const alive = useRef(true);
  /** 画面に「確かめられていない」を出している hold.id（送っている間・持ち直しの後は出さない）。 */
  const [unconfirmedId, setUnconfirmedId] = useState<string | null>(null);
  /** 開いた時の控えの照合が進行中か（一覧の段で、結果が出る前に失敗の案内を出さないため）。 */
  const [checkingStartup, setCheckingStartup] = useState(false);
  /** 端末の控えの読み取りと、開いた時の照合。終わるまで門は閉じている。 */
  const reading = useRef<{ done: Promise<void>; finished: boolean; showedDone: boolean } | null>(null);
  const viewNow = useRef(deps.view);
  viewNow.current = deps.view;
  /** 段や履歴が動いた回数（戻ってから進んで同じ段に戻った時も進む）。開いた時の照合は、一度も動いていない時だけ効かせる。 */
  const viewMoves = useRef(0);
  useLayoutEffect(() => { viewMoves.current++; }, [deps.view, deps.popGeneration]);

  /** 控え（画面の中）を書き換える唯一の関数。書くたびに新しい物になり、古い控えで始めた返事は効かなくなる。null で解き、端末の控えも解く。 */
  function setControl(next: SeatControl | null) {
    const prev = controlRef.current;
    if (prev?.holdId !== next?.holdId) verifiedConfirmedId.current = null;
    controlRef.current = next && { storeId: next.storeId, holdId: next.holdId, expiresAt: next.expiresAt };
    if (!next && prev) void forgetUnconfirmedHold(prev.storeId, prev.holdId);
  }

  /** 返事を控えと画面に効かせてよいか（唯一の判定）。この画面が生きていて、始めた時の控えが今の控えのままで、op が今の操作の時だけ（op が無いのは開いた時の照合）。 */
  const live = (c: SeatControl, op?: number) => alive.current && controlRef.current === c && (op === undefined || ops.isCurrent(op));

  /** 受付済みと確かめられた：受付済みの画面へ（2件目は作らない）。 */
  function showConfirmed(row: RestaurantCustomerBooking, notice: string | null) {
    deps.setDoneNotice(notice);
    deps.setResult({ booking: row, changed: false });
    dropHold();
    setError(null);
    deps.showDone();
  }

  /** 仮押さえを画面からクリアする（返すのは呼ぶ側）。 */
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
  async function checking<T>(op: number, run: () => Promise<T>): Promise<T> {
    ops.hold(op, 'check');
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
   * 門の照合の結果。取り消し済み・期限切れ：開く。受付済み：'done' なら受け付けましたへ（閉じる）、'continue'（一覧で確定済みを見た後）なら開く。
   * まだ仮押さえ（返せなかった）・読めない：閉じて「前のご予約が入っている可能性」。
   */
  function applyGate(c: SeatControl, check: HoldCheck, onConfirmed: GateConfirmedPolicy): boolean {
    if (check.kind === 'unknown' || check.kind === 'held') {
      setUnconfirmedId(c.holdId);
      setError(SEAT_UNCONFIRMED_TEXT.blocked);
      return false;
    }
    settle();
    setError(null);
    const policy = typeof onConfirmed === 'function' ? onConfirmed(c.holdId) : onConfirmed;
    if (check.kind === 'confirmed' && policy === 'done') {
      showConfirmed(check.row, null);
      return false;
    }
    dropHold();
    return true;
  }

  /**
   * 一覧の段での照合結果の反映。
   * - 読めない・まだ仮押さえ（返せなかった）：控えを残し、自動での再取得は繰り返さない。
   * - 取り消し済み・期限切れ：控えを解き、予約が取れていない案内を出して一覧を再取得する（「お取りしている途中」を消す）。
   * - 受付済み：一覧を再取得し、その予約が確定として一覧に出てから控えを解く（出ない・読めない間は控えを残す）。
   */
  async function applyMineCheck(c: SeatControl, check: HoldCheck, stillHere: () => boolean): Promise<void> {
    if (!live(c) || !stillHere()) return;
    if (check.kind === 'unknown' || check.kind === 'held') {
      setUnconfirmedId(c.holdId);
      return;
    }
    if (check.kind === 'cancelled' || check.kind === 'expired') {
      settle();
      deps.setMineNotice?.(SEAT_UNCONFIRMED_TEXT.mineNotCompleted);
      await deps.reloadMineAfterCheck?.({ dropPendingId: c.holdId, isLive: () => alive.current && stillHere() });
      return;
    }
    verifiedConfirmedId.current = c.holdId;
    deps.setMineNotice?.(null);
    if (!deps.reloadMineAfterCheck) {
      settle();
      return;
    }
    const loaded = await deps.reloadMineAfterCheck({ isLive: () => live(c) && stillHere() });
    if (loaded && live(c) && stillHere() && deps.isConfirmedOnMine?.(c.holdId)) {
      settle();
    }
  }

  /**
   * 端末の控えを読み、あれば開いた時に照合する（1回だけ）。開いた時の段のままなら、受付済みは受け付けましたへ（予約の一覧で開いた時は一覧を再取得する）。
   * 照合の間に段や履歴が動いていたら（戻ってから進んで同じ段に戻った時も）、結果は効かせず控えを残す（次の門でもう一度照合する）。
   */
  function ensureReading(storeId: string): Promise<void> {
    if (reading.current) return reading.current.done;
    const entry = { done: Promise.resolve(), finished: false, showedDone: false };
    reading.current = entry;
    const openedOn = viewNow.current;
    const movesAtOpen = viewMoves.current;
    let hadStored = false;
    entry.done = (async () => {
      const stored = await storedUnconfirmedEntry(storeId);
      if (!stored || !alive.current) return;
      hadStored = true;
      setControl({ storeId, ...stored });
      const c = controlRef.current!;
      setCheckingStartup(true);
      setUnconfirmedId(stored.holdId);
      const check = await verify(c, true);
      if (!check || viewMoves.current !== movesAtOpen) return;
      if (openedOn === 'mine') {
        await applyMineCheck(c, check, () => viewMoves.current === movesAtOpen);
        return;
      }
      if (check.kind === 'unknown' || check.kind === 'held') return;
      settle();
      if (check.kind !== 'confirmed') return;
      entry.showedDone = true;
      showConfirmed(check.row, null);
    })().finally(() => {
      entry.finished = true;
      if (hadStored && alive.current) setCheckingStartup(false);
    });
    return entry.done;
  }

  /**
   * 新しい仮押さえを作ってよいか（仮押さえを作る呼び出しは必ずここを通す）。
   * onConfirmed：受付済みだった時に受け付けましたへ進む（'done'）か、一覧で確定済みを見た後なので続ける（'continue'）か。
   * 控えが無く読み終わっている時は、待たずにその場で true を返す（押した直後に送る・二度押しを防ぐ）。
   * 同じ端末の別画面が後から書いた控えも、門を通る時に端末から確かめる。
   * op は呼ぶ側が begin で取った操作。照合の途中で段を離れた（op が終わった）ら、控えを残して false。
   */
  function holdGate(onConfirmed: GateConfirmedPolicy, op: number): true | Promise<boolean> {
    if (!store) return Promise.resolve(false);
    const pending = ensureReading(store.id);
    const entry = reading.current!;
    // 控えの24時間が過ぎた：端末の控えと同じく、それ以上は閉じない。
    if (controlRef.current && Date.now() >= controlRef.current.expiresAt) settle();
    if (entry.finished && !controlRef.current) {
      const external = storedUnconfirmedEntryNow(store.id);
      if (external === null) return true;
      if (external) {
        setControl({ storeId: store.id, ...external });
        setUnconfirmedId(external.holdId);
      }
    }
    const waited = !entry.finished;
    return checking(op, async () => {
      await pending;
      // 待っている間に操作が終わった・照合で受付済みと分かり受け付けましたを出した：その押下では作らない。
      if (!alive.current || !ops.isCurrent(op) || (waited && entry.showedDone)) return false;
      if (controlRef.current && Date.now() >= controlRef.current.expiresAt) settle();
      if (!controlRef.current) {
        const external = await storedUnconfirmedEntry(store.id);
        if (!alive.current || !ops.isCurrent(op)) return false;
        if (external) {
          setControl({ storeId: store.id, ...external });
          setUnconfirmedId(external.holdId);
        }
      }
      const c = controlRef.current;
      if (!c) return true;
      const check = await verify(c, true, op);
      return check ? applyGate(c, check, onConfirmed) : false;
    });
  }

  /** 確認の画面の「もう一度確かめる」（時間切れの時も）。確認の画面に留まったまま、その予約を読み直す。 */
  async function recheck() {
    if (!controlRef.current || ops.busyRef.current) return;
    const op = ops.begin();
    await checking(op, async () => {
      const c = controlRef.current;
      if (!c) return;
      setError(null);
      const check = await verify(c, false, op);
      if (check) afterConfirmCheck(c, check, null);
    });
  }

  /** 予約の一覧の画面の「もう一度確かめる」。1回だけ照合し、決まったら一覧も再取得する（自動で繰り返さない）。 */
  async function recheckMine() {
    if (!store || !controlRef.current || ops.busyRef.current) return;
    const op = ops.begin();
    await checking(op, async () => {
      await ensureReading(store.id);
      const c = controlRef.current;
      if (!c || !ops.isCurrent(op)) return;
      setError(null);
      const check = await verify(c, true, op);
      if (!check) return;
      await applyMineCheck(c, check, () => ops.isCurrent(op));
    });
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
   * 確定を送る直前に控える（送っている間に戻る・閉じても、次の仮押さえの前・開いた時に照合する）。画面にはまだ出さない。
   * 端末へ書くのはここだけ。同じ hold.id の送り直しは最初の期限のまま（期限を過ぎていれば書かない）。
   * 鍵が既にあればその場で書いて控えを返す。まだ無ければ鍵を用意し、その間に操作 op が終わっていたら控えを書かずに null を返す。
   */
  function rememberBeforeSend(holdId: string, op: number): SeatControl | null | Promise<SeatControl | null> {
    if (!store) return null;
    const storeId = store.id;
    const prev = controlRef.current;
    const expiresAt = prev?.holdId === holdId ? prev.expiresAt : Date.now() + SEAT_UNCONFIRMED_TTL_MS;
    const commit = () => {
      setControl({ storeId, holdId, expiresAt });
      rememberUnconfirmedHoldNow(storeId, holdId, expiresAt);
      return controlRef.current;
    };
    if (rememberUnconfirmedHoldNow(storeId, holdId, expiresAt)) {
      setControl({ storeId, holdId, expiresAt });
      return controlRef.current;
    }
    return prepareUnconfirmedHoldOwner().then(() => (alive.current && ops.isCurrent(op) ? commit() : null));
  }

  // 開いた時：この店・この本人の確かめられていない仮押さえが端末に控えてあれば、先に照合する。
  useEffect(() => {
    if (deps.ready && store) void ensureReading(store.id);
  }, [deps.ready, store]); // eslint-disable-line react-hooks/exhaustive-deps
  // 同じ端末の別画面が控えを書いた時も、storage 通知で受け取って門を閉じる（消えた通知では受付済みか分からないので勝手に開けない）。
  useEffect(() => {
    if (!deps.ready || !store) return;
    const storeId = store.id;
    const onStorage = (event: StorageEvent) => {
      if (event.key !== null && event.key !== SEAT_UNCONFIRMED_STORAGE_KEY) return;
      if (ops.busyRef.current) return;
      void storedUnconfirmedEntry(storeId).then((stored) => {
        if (!alive.current || ops.busyRef.current || !stored) return;
        if (controlRef.current?.holdId === stored.holdId) return;
        setControl({ storeId, ...stored });
        setUnconfirmedId(stored.holdId);
        if (viewNow.current === 'confirm') setError(SEAT_UNCONFIRMED_TEXT.blocked);
      });
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, [deps.ready, store]); // eslint-disable-line react-hooks/exhaustive-deps
  // 一覧の照合で受付済みと分かった後、一覧の再試行でその予約が確定として出たら控えを解く。
  useEffect(() => {
    const c = controlRef.current;
    if (c && deps.mineReadyRows && verifiedConfirmedId.current === c.holdId && deps.isConfirmedOnMine?.(c.holdId)) {
      settle();
    }
  }, [deps.mineReadyRows]); // eslint-disable-line react-hooks/exhaustive-deps
  // 画面を閉じた後（店を替えた時も）に届いた返事は、控えにも画面にも効かせない。
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);

  return {
    controlRef,
    unconfirmedId,
    checkingStartup,
    settle,
    showConfirmed,
    holdGate,
    recheck,
    recheckMine,
    verify,
    afterConfirmCheck,
    rememberBeforeSend,
  };
}
