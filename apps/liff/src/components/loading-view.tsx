import Spinner from './ui/spinner.js';
import { useEffect, useState, type ReactNode } from 'react';
import { LOADING_LABEL } from '../lib/user-message.js';

/**
 * 読み込み中の見せ方 (全画面で同じ)。
 * ★V8 : 中身の形 (灰色の棒とカードの骨組み) を出す。
 * 回る印と文言だけにしない。文言は読み上げ用に残す (目には出さない)。
 * ★A: 明滅ではなく左から右へ流れる光。0.3秒以内に読めたら出さない。
 */
export default function LoadingView({ label = LOADING_LABEL }: { label?: string }) {
  const [show, setShow] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setShow(true), 300);
    return () => clearTimeout(timer);
  }, []);
  if (!show) {
    return <div role="status" aria-live="polite" aria-busy="true" aria-label={label} className="sr-only" />;
  }
  return (
    <div
      className="space-y-3"
      role="status"
      aria-live="polite"
      aria-busy="true"
      aria-label={label}
      data-design-node="AcTHQ"
    >
      <div className="space-y-3.5" aria-hidden="true">
        <div className="liff-shimmer-bone h-6 w-full rounded bg-liff-chip" />
        <div className="liff-shimmer-bone h-3.5 w-50 max-w-full rounded bg-liff-chip" />
        {[0, 1, 2].map((i) => (
          <div key={i} className="liff-shimmer-bone h-[84px] rounded bg-liff-chip" />
        ))}
      </div>
    </div>
  );
}

/** 短い処理の進行状況。中央の操作案内と、一覧の補助的な読込状態で使う。 */
export function InlineStatus({children,loading=true,align='start'}:{children:ReactNode;loading?:boolean;align?:'start'|'center'}){
 return <p role="status" aria-busy={loading||undefined} className={align==='center'?'flex items-center justify-center gap-1.5 text-center text-xs leading-[18px] text-liff-sub':'flex items-center gap-2 text-xs leading-[18px] text-liff-sub'}>
  {loading?<Spinner className="h-3.5 w-3.5"/>:null}<span>{children}</span>
 </p>;
}
