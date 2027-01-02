import { useEffect, useRef } from 'react';

/** 端末の戻るで窓だけを閉じる（予約の段は戻さない）。窓の分の履歴を1つ積み、閉じたら取り除く。 */
export function useBackCloses(onBack: () => void, enabled = true) {
  const latest = useRef(onBack);
  latest.current = onBack;
  useEffect(() => {
    if (!enabled) return;
    const mark = `back-closes-${Math.random().toString(36).slice(2)}`;
    const href = window.location.href;
    let ours = true;
    window.history.pushState({ ...(window.history.state ?? {}), backCloses: mark }, '', href);
    const onPop = (event: PopStateEvent) => {
      // 窓の分の履歴が外れた時だけ受ける。URL は変わらないので、ほかの戻るの仕組みには渡さない。
      if (!ours) return;
      if ((event.state as { backCloses?: string } | null)?.backCloses === mark) return;
      ours = false;
      event.stopImmediatePropagation();
      latest.current();
    };
    window.addEventListener('popstate', onPop, true);
    return () => {
      if (ours && (window.history.state as { backCloses?: string } | null)?.backCloses === mark) {
        // ボタン・外側で閉じた：積んだ履歴を取り除く。その戻る（URL が同じもの）だけを受けて止める。
        // 届かなかった時に、あとのお客さまの戻るを食べないよう、受け止めは少しの間だけにする。
        const stop = () => { window.clearTimeout(timer); window.removeEventListener('popstate', swallow, true); };
        const swallow = (event: PopStateEvent) => { if (window.location.href === href) event.stopImmediatePropagation(); stop(); };
        const timer = window.setTimeout(stop, 1000);
        window.addEventListener('popstate', swallow, true);
        window.history.back();
      }
      ours = false;
      window.removeEventListener('popstate', onPop, true);
    };
  }, [enabled]);
}
