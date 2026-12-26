import { useEffect, useState, type ComponentType, type ReactNode } from 'react';
import { logFailure } from '../lib/user-message.js';
import { loadedView, preloadView } from '../lib/deferred-load.js';
import LoadErrorView from './load-error-view.js';
import { InlineStatus } from './loading-view.js';
import ActionGroup from './ui/action-group.js';
import Button from './ui/button/index.js';

/** 押した時だけ使う下の窓を、開いた時に読む。読めない間も閉じられ、失敗はその場で読み直せる。 */
export default function DeferredSheet<P extends object>({ label, load, onClose, children }: {
  label: string;
  load: () => Promise<{ default: ComponentType<P> }>;
  onClose: () => void;
  children: (View: ComponentType<P>) => ReactNode;
}) {
  // 先に読んでおいた窓は「読み込み中」を挟まずにすぐ出す。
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
      (View) => { if (live) setView({ View }); },
      (cause) => { logFailure('deferred-sheet', cause); if (live) setFailed(true); },
    );
    return () => { live = false; };
  }, [load, attempt]); // eslint-disable-line react-hooks/exhaustive-deps
  if (view) return children(view.View);
  return (
    <div className="fixed inset-0 z-50 text-ink" role="dialog" aria-modal="true" aria-label={label}>
      <Button variant="overlay" aria-label="閉じる" onClick={onClose} />
      <div className="absolute inset-x-0 bottom-0 mx-auto w-full max-w-md space-y-4 rounded-t-(--liff-radius-lg) bg-canvas p-4 pb-8">
        {failed ? <LoadErrorView inline onRetry={() => setAttempt((n) => n + 1)} /> : <InlineStatus>読み込み中</InlineStatus>}
        <ActionGroup><Button variant="secondary" onClick={onClose}>閉じる</Button></ActionGroup>
      </div>
    </div>
  );
}
