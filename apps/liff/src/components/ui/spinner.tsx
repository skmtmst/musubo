/**
 * LIFF 共通のくるくる（ボタンや短い状態行の中で処理中を伝える 16px の輪）。
 * 色は親の currentColor を引き継ぐ。動きを減らす設定（prefers-reduced-motion）では回さない。
 */
export default function Spinner({ className = 'h-4 w-4' }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
      data-liff-spinner=""
      className={`liff-spinner shrink-0 ${className}`}
    >
      <circle cx="12" cy="12" r="9" stroke="currentColor" strokeWidth="2.5" opacity="0.25" />
      <path d="M21 12a9 9 0 0 0-9-9" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" />
    </svg>
  );
}
