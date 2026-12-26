import { useEffect, useState, type ComponentType, type ReactNode } from 'react';
import { logFailure } from '../lib/user-message.js';
import { loadedView, preloadView, type DeferredLoad } from '../lib/deferred-load.js';
import LoadErrorView from './load-error-view.js';
import { InlineStatus } from './loading-view.js';

/**
 * 最初の画面に要らない段の中身を、その段を開いた時に読む。読んでいる間は「読み込み中」、
 * 読めなければその場で読み直せる。下の帯（戻る・LINEに戻るなど）は段の側にあるので、読めない間も使える。
 * fallback は読めていない間だけ出す物（その段で伝えたい文と、前の段へ戻る道）。
 */
export default function DeferredView<P extends object>({ name, load, children, fallback, onReady }: {
  /** 失敗の記録に付ける名前。 */
  name: string;
  load: DeferredLoad<P>;
  children: (View: ComponentType<P>) => ReactNode;
  fallback?: ReactNode;
  onReady?: () => void;
}) {
  const [view, setView] = useState<{ View: ComponentType<P> } | null>(() => {
    const known = loadedView(load);
    return known ? { View: known } : null;
  });
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (view) return;
    let live = true;
    setFailed(false);
    preloadView(load).then(
      (View) => { if (live) { setView({ View }); onReady?.(); } },
      (cause) => { logFailure(name, cause); if (live) setFailed(true); },
    );
    return () => { live = false; };
  }, [load, name, attempt]); // eslint-disable-line react-hooks/exhaustive-deps
  if (view) return children(view.View);
  return (
    <>
      {failed ? <LoadErrorView inline onRetry={() => setAttempt((n) => n + 1)} /> : <InlineStatus>読み込み中</InlineStatus>}
      {fallback}
    </>
  );
}
