import { useEffect, type ComponentType } from 'react';

/** 後から読む段・窓の読み込み。default に画面の部品を持つ。 */
export type DeferredLoad<P> = () => Promise<{ default: ComponentType<P> }>;

// 一度読めた物は覚えておき、次に開いた時に「読み込み中」を挟まずにすぐ出す。
const ready = new Map<DeferredLoad<never>, ComponentType<never>>();

/** 読んでおく。読めた物は覚えておく。 */
export function preloadView<P>(load: DeferredLoad<P>): Promise<ComponentType<P>> {
  return load().then((module) => {
    ready.set(load as DeferredLoad<never>, module.default as ComponentType<never>);
    return module.default;
  });
}

/** 読み終えた部品。まだなら undefined。 */
export function loadedView<P>(load: DeferredLoad<P>): ComponentType<P> | undefined {
  return ready.get(load as DeferredLoad<never>) as ComponentType<P> | undefined;
}

/** 読み終えているか。読み終えるまで押せないボタンに使う。 */
export function viewReady<P>(load: DeferredLoad<P>): boolean {
  return ready.has(load as DeferredLoad<never>);
}

/** 押す前に、手が空いた時に読んでおく。読めなくても、開いた時に読み直せる。 */
export function usePreloadWhenIdle<P>(load: DeferredLoad<P>): void {
  useEffect(() => {
    const preload = () => { void preloadView(load).catch(() => undefined); };
    if (typeof window.requestIdleCallback === 'function') {
      const handle = window.requestIdleCallback(preload, { timeout: 2000 });
      return () => window.cancelIdleCallback(handle);
    }
    const timer = window.setTimeout(preload, 200);
    return () => window.clearTimeout(timer);
  }, [load]);
}
