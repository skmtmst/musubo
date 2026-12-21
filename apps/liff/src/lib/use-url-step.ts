import { useCallback, useEffect, useRef, useState } from 'react';

/** 手順をURLに残す。戻るで前の手順へ戻し、再読込では未復元の入力で確定へ進ませない。 */
export function useUrlStep<T extends string>(initial: T, options?: {
  search: string;
  write: (search: URLSearchParams, replace: boolean) => void;
  /**
   * ルーターの最後の移動の種類（React Router の useNavigationType）。渡すと、URL から手順を写すのは
   * 端末の戻る・進む（POP）の時だけにする。ルーターは URL の更新を後回しにするので、自分で書いた URL が
   * 遅れて届いても、それで今の手順を戻さない。
   */
  navigationType?: string;
}) {
  const [step, setValue] = useState(initial);
  const current = useRef(step);
  current.current = step;
  const visited = useRef(new Set<string>([initial]));
  const writer = useRef(options);
  writer.current = options;
  const read = () => new URLSearchParams(writer.current?.search ?? window.location.search).get('step');
  /** replace は履歴を増やさずに今の手順を置き換える（開けない手順から前の手順へ戻すとき）。 */
  const setStep = useCallback((next: T, options?: { replace?: boolean }) => {
    if (current.current === next) return;
    current.current = next;
    visited.current.add(next);
    setValue(next);
    const replace = options?.replace === true;
    const query = new URLSearchParams(writer.current?.search ?? window.location.search);
    query.set('step', next);
    if (writer.current) writer.current.write(query, replace);
    else if (replace) window.history.replaceState(window.history.state, '', `${window.location.pathname}?${query}${window.location.hash}`);
    else window.history.pushState(window.history.state, '', `${window.location.pathname}?${query}${window.location.hash}`);
  }, []);
  useEffect(() => {
    if (writer.current?.navigationType && writer.current.navigationType !== 'POP') return;
    const next = read();
    if (next && visited.current.has(next)) setValue(next as T);
    else {
      setValue(initial);
      if (!next) return;
      const query = new URLSearchParams(writer.current?.search ?? window.location.search);
      query.set('step', initial);
      if (writer.current) writer.current.write(query, true);
      else window.history.replaceState(window.history.state, '', `${window.location.pathname}?${query}${window.location.hash}`);
    }
  }, [options?.search, options?.navigationType, initial]);
  useEffect(() => {
    const back = () => {
      const next = new URLSearchParams(window.location.search).get('step');
      setValue(next && visited.current.has(next) ? next as T : initial);
    };
    window.addEventListener('popstate', back);
    return () => window.removeEventListener('popstate', back);
  }, [initial]);
  return [step, setStep] as const;
}
