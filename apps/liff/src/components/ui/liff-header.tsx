import Button from './button/index.js';
import { useEffect, useState } from 'react';
import liff from '../../lib/liff-runtime.js';
import { api } from '../../lib/api.js';
import { logFailure } from '../../lib/user-message.js';
import Icon from './icon.js';
import { getLiffId } from '../../lib/liff-auth.js';

// 店名は画面ごとに読み直さない。最初に取れた値をモジュールに持つ。
const cachedShopNames = new Map<string, string>();
function accountKey() { try { return getLiffId(); } catch { return ''; } }

/**
 * ★V8 の上の帯。×・題・店名の1行 (高さ48)。全画面で同じ形。
 * 店名は /api/liff/config の accountName。読めないときは空のままにする
 * (帯の形は変えず、店名のところだけ空ける)。
 */
export function liffDocumentTitle(title: string): string {
  const name = title.trim();
  return name ? `${name} | musubo` : 'musubo';
}

/**
 * onBack を渡した段では、左の × は「この段を閉じる」（前の段へ戻る）にする（絵 kwC8E の × のまま）。
 * ページの中に戻るリンクは置かない。backLabel は読み上げの名前。
 */
export default function LiffHeader({ title, onBack, backLabel = '戻る', storeName, storeFirst = false, action }: { storeFirst?: boolean; title: string; onBack?: () => void; backLabel?: string; storeName?: string; /** 右上に置く操作。題は真ん中のまま保つ。 */ action?: { label: string; onClick: () => void } }) {
  const key = accountKey();
  const [loadedName, setLoadedName] = useState<{ key: string; name: string } | null>(null);
  const [failedKey, setFailedKey] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const shopName = storeName ?? (loadedName?.key === key ? loadedName.name : cachedShopNames.get(key) ?? null);

  // 飲食店予約は店名を先に出す。ほかの画面は共通の画面名を使う。
  useEffect(() => {
    document.title = storeFirst && shopName?.trim() ? `${shopName.trim()} | ${title}` : liffDocumentTitle(title);
  }, [title, shopName, storeFirst]);

  useEffect(() => {
    if (storeName !== undefined || cachedShopNames.has(key)) return;
    let alive = true;
    setFailedKey(null);
    Promise.resolve()
      .then(() => api.liffConfig())
      .then((r) => {
        const name = r.data?.accountName;
        if (r.success === false || typeof name !== 'string' || !name.trim()) throw new Error('invalid_account_name');
        if (alive) { cachedShopNames.set(key, name); setLoadedName({ key, name }); }
      })
      .catch((e) => {
        logFailure('liff-config', e);
        if (alive) setFailedKey(key);
      });
    return () => { alive = false; };
  }, [key, storeName, attempt]);

  return (
    <header className="sticky top-0 z-10 border-b border-liff-line bg-canvas">
      <div className="mx-auto flex min-h-(--liff-header-h) w-full max-w-md items-center gap-2 px-3">
        <div className={action ? 'flex w-18 shrink-0' : 'contents'}>{onBack ? (
          <Button variant="icon" type="button" aria-label={backLabel} onClick={onBack}>
            <Icon name="x" className="h-5 w-5" />
          </Button>
        ) : (!storeFirst || !liff.isInClient?.()) ? (
          <Button variant="icon"
            type="button"
            aria-label="閉じる"
            onClick={() => liff.closeWindow()}
          >
            <Icon name="x" className="h-5 w-5" />
          </Button>
        ) : <span className="h-10 w-8 shrink-0" aria-hidden="true" />}</div>
        <div className="flex min-w-0 flex-1 flex-col items-center py-1">
          <p className="max-w-full truncate text-[13px] font-bold text-ink">
            {storeFirst ? shopName || title : title}
          </p>
          {shopName && (
            <p
              className="max-w-full truncate text-[10px] text-liff-sub"
              title={shopName}
            >
              {storeFirst ? title : shopName}
            </p>
          )}
          {failedKey === key && !shopName && <Button variant="link" type="button" aria-label="店名を確認し直す" onClick={() => { setFailedKey(null); setAttempt(n => n + 1); }}>店名を再読込</Button>}
        </div>
        {/* 題を真ん中に置くための空き。押せない「…」は出さない。 */}
        {action ? <div className="flex w-18 shrink-0 justify-end"><Button variant="inline-action" className="rounded-full!" onClick={action.onClick}>{action.label}</Button></div>
          : <span className="h-10 w-8 shrink-0" aria-hidden="true" />}
      </div>
    </header>
  );
}
