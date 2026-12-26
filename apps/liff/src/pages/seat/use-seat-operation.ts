import { useCallback, useLayoutEffect, useRef, useState } from 'react';

/** 今の操作を扱う口（席の予約の画面と、確かめられていない予約の入れ物が使う）。 */
export type SeatOperations<K extends string> = {
  /** 今の操作を終わらせ、新しい操作の番号を取る。 */
  begin: () => number;
  /** 今の操作を終わらせる（番号は取らない）。 */
  end: () => void;
  isCurrent: (op: number) => boolean;
  /** busy を立てる。その操作がもう終わっていたら立てずに false。 */
  hold: (op: number, kind?: K | null) => boolean;
  /** busy を下ろす。その操作が busy を持っている時だけ下ろして true。 */
  release: (op: number) => boolean;
  /** 返事を画面に効かせる唯一の口（段・URL の移動を含む）。今の操作の時だけ move を呼んで true。 */
  move: (op: number, move: () => void) => boolean;
  busyRef: { readonly current: boolean };
  busy: boolean;
  kind: K | null;
};

/**
 * 席の予約の画面の「今の操作」（照合・仮押さえ・確定・取り消し・系列店への移動など、返事を待つ物）。
 *
 * 操作は begin で番号を1つ取る。busy（押せない・送っている間の表示）はその番号の物で、hold と release は今の操作の時だけ効く。
 * 段・URL・入力（contextKey）がどの道で変わった時も（ボタン・端末の戻る／進む・店の切り替え）、画面を閉じた時も、
 * 次の操作を始めた時も、ここ1か所で今の操作を終わらせて busy を下ろす。
 * 終わった操作の返事は move を通らないので画面も URL も動かさず、busy も触らない（新しい操作の busy を下ろさない）。
 */
export function useSeatOperation<K extends string>(contextKey: string, onEnd: () => void): SeatOperations<K> {
  const current = useRef(0);
  const owner = useRef<number | null>(null);
  const busyRef = useRef(false);
  const [busy, setBusy] = useState(false);
  const [kind, setKind] = useState<K | null>(null);
  const onEndRef = useRef(onEnd);
  onEndRef.current = onEnd;

  const drop = useCallback(() => {
    owner.current = null;
    busyRef.current = false;
    setBusy(false);
    setKind(null);
  }, []);
  const end = useCallback(() => {
    current.current++;
    drop();
    onEndRef.current();
  }, [drop]);
  useLayoutEffect(() => {
    end();
    return end;
  }, [contextKey, end]);

  const isCurrent = (op: number) => op === current.current;
  return {
    begin: () => {
      end();
      return current.current;
    },
    end,
    isCurrent,
    hold: (op, next = null) => {
      if (!isCurrent(op)) return false;
      owner.current = op;
      busyRef.current = true;
      setBusy(true);
      setKind(next);
      return true;
    },
    release: (op) => {
      if (owner.current !== op) return false;
      drop();
      return true;
    },
    move: (op, move) => {
      if (!isCurrent(op)) return false;
      move();
      return true;
    },
    busyRef,
    busy,
    kind,
  };
}
