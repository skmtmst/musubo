import { useEffect, useRef, useState } from 'react';
import Spinner from './spinner.js';

const DEFAULT_NOTE = '画面を閉じずにそのままお待ちください';
const DEFAULT_SLOW_NOTE = '混み合っています。もう少しお待ちください';
const DEFAULT_SLOW_AFTER_MS = 3000;

/**
 * LIFF 共通の送信中オーバーレイ。
 * 送信や取り消しなど通信待ちの間、画面全体に半透明の白い面を重ねて下の誤操作を防ぎ、
 * 3秒を超えたら混み合いの案内へ切り替える。動きを減らす設定では Spinner 側で回転を止める。
 */
export default function SubmittingOverlay({
  open,
  title,
  note = DEFAULT_NOTE,
  slowNote = DEFAULT_SLOW_NOTE,
  slowAfterMs = DEFAULT_SLOW_AFTER_MS,
}: {
  open: boolean;
  title: string;
  note?: string;
  slowNote?: string;
  slowAfterMs?: number;
}) {
  const activeKey = open ? `${title}\0${slowAfterMs}` : null;
  const [slowKey, setSlowKey] = useState<string | null>(null);
  const slow = activeKey !== null && slowKey === activeKey;
  const overlayRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!activeKey) {
      setSlowKey(null);
      return;
    }
    setSlowKey(null);
    const timer = window.setTimeout(() => {
      setSlowKey(activeKey);
    }, slowAfterMs);
    return () => {
      window.clearTimeout(timer);
    };
  }, [activeKey, slowAfterMs]);

  useEffect(() => {
    if (!open) return;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    overlayRef.current?.focus({ preventScroll: true });
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Tab' || event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        overlayRef.current?.focus({ preventScroll: true });
      }
    };
    document.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('keydown', onKeyDown, true);
      if (opener && document.contains(opener) && !(opener as HTMLButtonElement).disabled) {
        opener.focus({ preventScroll: true });
      }
    };
  }, [open]);

  if (!open) return null;

  return (
    <div
      ref={overlayRef}
      tabIndex={-1}
      data-liff-submitting-overlay=""
      onClick={(event) => {
        event.preventDefault();
        event.stopPropagation();
      }}
      onMouseDown={(event) => {
        event.stopPropagation();
      }}
      className="fixed inset-0 z-[60] flex items-center justify-center bg-canvas/85 px-6 text-center backdrop-blur-[2px] outline-none"
    >
      <div
        role="status"
        aria-live="polite"
        aria-atomic="true"
        aria-busy="true"
        className="flex max-w-xs flex-col items-center"
      >
        <Spinner className="h-8 w-8 text-liff-primary" />
        <p className="mt-4 text-base leading-6 font-bold text-ink [word-break:auto-phrase]">
          {title}
        </p>
        <p className="mt-1.5 text-xs leading-[18px] text-liff-sub [word-break:auto-phrase]">
          {slow ? slowNote : note}
        </p>
      </div>
    </div>
  );
}
